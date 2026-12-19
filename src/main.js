'use strict';

const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseProxy, toProxyRules, maskProxy, normalizeProxy, parseProxyList } = require('./proxy');
const { buildProfile, buildFingerprintScript, localeForCountry, acceptLanguage } = require('./fingerprint');

// 绿色版：打包后数据放在 exe 旁边的 data/ 目录，整个文件夹拷走即迁移。
// 目录不可写时（比如被放进 Program Files）自动退回系统 AppData。
if (app.isPackaged && process.platform === 'win32') {
  try {
    const portableData = path.join(path.dirname(app.getPath('exe')), 'data');
    fs.mkdirSync(portableData, { recursive: true });
    fs.accessSync(portableData, fs.constants.W_OK);
    app.setPath('userData', portableData);
  } catch { /* 退回默认 userData */ }
}

const SIDEBAR_DEFAULT = 288;
const TOOLBAR_HEIGHT = 52;
const MAX_ALIVE_VIEWS = 6;

let mainWindow = null;
let sidebarWidth = SIDEBAR_DEFAULT;
let accounts = [];
let proxyPool = [];
let settings = { autoAssign: true, windowBounds: null };
let activeId = null;
const views = new Map();
const viewState = new Map();
const lastUsed = new Map();
const poolStatus = new Map();

function storePath() {
  return path.join(app.getPath('userData'), 'accounts.json');
}

function encryptText(plain) {
  if (!plain) return '';
  if (safeStorage.isEncryptionAvailable()) {
    return 'enc:' + safeStorage.encryptString(plain).toString('base64');
  }
  return 'plain:' + Buffer.from(plain, 'utf8').toString('base64');
}

function decryptText(stored) {
  if (!stored) return '';
  try {
    if (stored.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
    if (stored.startsWith('plain:')) return Buffer.from(stored.slice(6), 'base64').toString('utf8');
  } catch { return ''; }
  return '';
}

function loadState() {
  try {
    const data = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
    accounts = (data.accounts || []).map((a) => ({ ...a, proxy: decryptText(a.proxyEnc), proxyEnc: undefined }));
    proxyPool = (data.proxyPoolEnc || []).map(decryptText).filter(Boolean);
    settings = { ...settings, ...(data.settings || {}) };
    activeId = data.activeId || (accounts[0] && accounts[0].id) || null;
  } catch {
    accounts = []; proxyPool = []; activeId = null;
  }
}

function saveState() {
  const data = {
    activeId,
    settings,
    accounts: accounts.map((a) => ({
      id: a.id, name: a.name, url: a.url, color: a.color, createdAt: a.createdAt,
      fingerprintSeed: a.fingerprintSeed, geo: a.geo || null,
      proxyEnc: encryptText(a.proxy || ''),
    })),
    proxyPoolEnc: proxyPool.map(encryptText),
  };
  const tmp = storePath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, storePath());
}

function usedProxyMap() {
  const map = new Map();
  for (const a of accounts) if (a.proxy) map.set(normalizeProxy(a.proxy), a);
  return map;
}

function proxyRank(p) {
  const st = poolStatus.get(p);
  if (!st) return [1, 0];
  if (st.ok) return [0, st.ms || 99999];
  return [2, 0];
}

function availableProxies(excludeProxy) {
  const used = usedProxyMap();
  return proxyPool
    .filter((p) => !used.has(p) && p !== excludeProxy)
    .filter((p) => { const st = poolStatus.get(p); return !st || st.ok; })
    .sort((a, b) => {
      const [ra, ma] = proxyRank(a); const [rb, mb] = proxyRank(b);
      return ra - rb || ma - mb;
    });
}

function publicState() {
  const used = usedProxyMap();
  return {
    activeId,
    settings: { autoAssign: settings.autoAssign },
    accounts: accounts.map((a) => ({
      id: a.id, name: a.name, url: a.url, color: a.color,
      proxy: a.proxy || '', proxyMasked: a.proxy ? maskProxy(a.proxy) : '',
      state: viewState.get(a.id) || null,
      fingerprint: (() => { const f = profileFor(a); return {
        screen: `${f.screen.width}x${f.screen.height}`, cores: f.hardwareConcurrency,
        memory: f.deviceMemory, gpu: f.gpuRenderer, timezone: f.timezone, locale: f.locale,
      }; })(),
    })),
    pool: proxyPool.map((p) => ({
      proxy: p,
      masked: maskProxy(p),
      usedBy: used.has(p) ? used.get(p).name : null,
      usedById: used.has(p) ? used.get(p).id : null,
      status: poolStatus.get(p) || null,
    })),
  };
}

function broadcast() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('accounts:updated', publicState());
  }
}

function toast(msg) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('toast', msg);
}

function profileFor(account) {
  if (!account.fingerprintSeed) account.fingerprintSeed = account.id;
  return buildProfile(account.fingerprintSeed, account.geo);
}

// 把指纹落到页面上：CDP 覆盖时区/语言/UA-CH + 注入脚本改 Canvas/WebGL/Audio 等。
// WebRTC 强制只走代理 UDP，杜绝真实 IP 穿透泄漏（多账号连坐的头号元凶）。
async function applyFingerprint(wc, account) {
  try { wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); } catch { /* 老版本忽略 */ }
  const profile = profileFor(account);
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    const send = (method, params) => wc.debugger.sendCommand(method, params).catch(() => {});
    await send('Page.enable');
    await send('Emulation.setTimezoneOverride', { timezoneId: profile.timezone });
    await send('Emulation.setLocaleOverride', { locale: profile.locale });
    await send('Network.setUserAgentOverride', {
      userAgent: chromeUA(),
      acceptLanguage: acceptLanguage(profile.locale),
      platform: 'Windows',
      userAgentMetadata: {
        brands: [
          { brand: 'Chromium', version: '130' },
          { brand: 'Google Chrome', version: '130' },
          { brand: 'Not?A_Brand', version: '99' },
        ],
        fullVersion: '130.0.6723.92',
        platform: 'Windows',
        platformVersion: '15.0.0',
        architecture: 'x86',
        model: '',
        mobile: false,
        bitness: '64',
      },
    });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: buildFingerprintScript(profile) });
  } catch { /* CDP 不可用时页面仍可正常使用 */ }
}

// 查代理出口 IP 的地理位置，让时区/语言跟出口一致（IP 在纽约、时区在上海是最典型的异常画像）
async function lookupGeo(account) {
  if (!account.proxy) return false;
  try {
    const sess = accountSession(account);
    const res = await sess.fetch('https://ipwho.is/');
    const data = await res.json();
    if (!data.success) return false;
    const geo = { timezone: data.timezone && data.timezone.id, locale: localeForCountry(data.country_code), country: data.country_code, ip: data.ip };
    const changed = !account.geo || account.geo.timezone !== geo.timezone || account.geo.locale !== geo.locale;
    account.geo = geo;
    const st = viewState.get(account.id) || {};
    st.exitIp = data.ip;
    viewState.set(account.id, st);
    saveState();
    if (changed && views.has(account.id)) {
      await applyFingerprint(views.get(account.id).webContents, account);
      views.get(account.id).webContents.reload();
    }
    broadcast();
    return true;
  } catch { return false; }
}

function chromeUA() {
  return app.userAgentFallback
    .replace(/\sElectron\/[\d.]+/, '')
    .replace(new RegExp(`\\s${app.getName()}/[\\d.]+`), '');
}

async function applyProxy(sess, proxyStr) {
  const parsed = parseProxy(proxyStr);
  if (!parsed) {
    await sess.setProxy({ mode: 'direct' });
    return null;
  }
  await sess.setProxy({ mode: 'fixed_servers', proxyRules: toProxyRules(parsed), proxyBypassRules: '<local>' });
  return parsed;
}

function accountSession(account) {
  return session.fromPartition(`persist:account-${account.id}`);
}

async function setAccountProxy(account, proxyStr, { reload = true } = {}) {
  account.proxy = proxyStr ? normalizeProxy(proxyStr) : '';
  account.geo = null;
  const st = viewState.get(account.id) || {};
  delete st.exitIp;
  viewState.set(account.id, st);
  if (views.has(account.id)) {
    await applyProxy(accountSession(account), account.proxy);
    if (reload) views.get(account.id).webContents.reload();
  }
}

function handleShortcut(event, input) {
  if (input.type !== 'keyDown') return;
  const mod = input.control || input.meta;
  if (mod && /^[1-9]$/.test(input.key)) {
    const target = accounts[Number(input.key) - 1];
    if (target) { event.preventDefault(); activate(target.id); }
  } else if (input.control && input.key === 'Tab' && accounts.length > 1) {
    event.preventDefault();
    const idx = accounts.findIndex((a) => a.id === activeId);
    const step = input.shift ? -1 : 1;
    activate(accounts[(idx + step + accounts.length) % accounts.length].id);
  } else if (input.key === 'F5' || (mod && input.key.toLowerCase() === 'r')) {
    const view = views.get(activeId);
    if (view) { event.preventDefault(); view.webContents.reload(); }
  }
}

function wireWebContents(wc, account) {
  wc.setUserAgent(chromeUA());
  applyFingerprint(wc, account);
  wc.on('before-input-event', handleShortcut);

  const update = () => {
    const prev = viewState.get(account.id) || {};
    viewState.set(account.id, {
      ...prev,
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
      canGoForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward(),
    });
    broadcast();
  };
  wc.on('did-navigate', update);
  wc.on('did-navigate-in-page', update);
  wc.on('page-title-updated', update);
  wc.on('did-start-loading', update);
  wc.on('did-stop-loading', update);
  wc.on('render-process-gone', () => { if (!wc.isDestroyed()) wc.reload(); });

  wc.setWindowOpenHandler(({ url }) => {
    if (!/^https?:\/\//i.test(url)) {
      if (/^(mailto|tel):/i.test(url)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 520, height: 720, autoHideMenuBar: true,
        webPreferences: { session: accountSession(account), sandbox: true, contextIsolation: true },
      },
    };
  });
  wc.on('did-create-window', (child) => wireWebContents(child.webContents, account));

  wc.on('will-navigate', (event, url) => {
    if (!/^(https?|about|data|blob):/i.test(url)) {
      event.preventDefault();
      if (/^(mailto|tel):/i.test(url)) shell.openExternal(url).catch(() => {});
    }
  });
}

function ensureView(account) {
  let view = views.get(account.id);
  if (view) return view;
  const sess = accountSession(account);
  view = new WebContentsView({
    webPreferences: { session: sess, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  views.set(account.id, view);
  mainWindow.contentView.addChildView(view);
  wireWebContents(view.webContents, account);

  if (!sess.__langWired) {
    sess.__langWired = true;
    sess.webRequest.onBeforeSendHeaders((details, callback) => {
      details.requestHeaders['Accept-Language'] = acceptLanguage(profileFor(account).locale);
      callback({ requestHeaders: details.requestHeaders });
    });
  }
  sess.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(['notifications', 'clipboard-sanitized-write'].includes(permission));
  });
  if (!sess.__downloadWired) {
    sess.__downloadWired = true;
    sess.on('will-download', (_event, item) => {
      // 不自动落盘：弹系统保存对话框，由主人确认位置（防恶意站点静默投放文件）
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
      item.once('done', (_e, state) => {
        if (state === 'completed') toast(`下载完成：${item.getFilename()}`);
      });
    });
  }

  applyProxy(sess, account.proxy).catch((err) => toast(`代理设置失败（${account.name}）：${err.message}`));
  view.webContents.loadURL(account.url).catch(() => {});
  return view;
}

function layoutViews() {
  if (!mainWindow) return;
  const [w, h] = mainWindow.getContentSize();
  for (const [id, view] of views) {
    const visible = id === activeId;
    view.setVisible(visible);
    if (visible) {
      view.setBounds({ x: sidebarWidth, y: TOOLBAR_HEIGHT, width: Math.max(0, w - sidebarWidth), height: Math.max(0, h - TOOLBAR_HEIGHT) });
    }
  }
}

function suspendIdleViews() {
  while (views.size > MAX_ALIVE_VIEWS) {
    const candidates = [...views.keys()]
      .filter((id) => id !== activeId)
      .sort((a, b) => (lastUsed.get(a) || 0) - (lastUsed.get(b) || 0));
    if (!candidates.length) break;
    const id = candidates[0];
    const view = views.get(id);
    mainWindow.contentView.removeChildView(view);
    view.webContents.close();
    views.delete(id);
  }
}

function activate(id) {
  const account = accounts.find((a) => a.id === id);
  if (!account) return;
  activeId = id;
  lastUsed.set(id, Date.now());
  ensureView(account);
  layoutViews();
  suspendIdleViews();
  if (account.proxy && !account.geo) lookupGeo(account).catch(() => {});
  saveState();
  broadcast();
}

app.on('login', (event, webContents, _request, authInfo, callback) => {
  if (!authInfo.isProxy) return;
  for (const account of accounts) {
    const view = views.get(account.id);
    const owned = (view && view.webContents.id === webContents.id)
      || webContents.session === accountSession(account);
    if (owned) {
      const parsed = parseProxy(account.proxy);
      if (parsed && parsed.username) {
        event.preventDefault();
        callback(parsed.username, parsed.password);
        return;
      }
    }
  }
});

async function testExitIp(sess, timeoutMs = 12000) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await sess.fetch('https://api.ipify.org?format=json', { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return { ip: data.ip, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function testOneProxy(proxyStr, timeoutMs = 9000) {
  const sess = session.fromPartition(`temp-proxy-test-${crypto.randomUUID()}`);
  try {
    await applyProxy(sess, proxyStr);
    const r = await testExitIp(sess, timeoutMs);
    return { ok: true, ip: r.ip, ms: r.ms, checkedAt: Date.now() };
  } catch {
    return { ok: false, checkedAt: Date.now() };
  } finally {
    await sess.clearStorageData().catch(() => {});
  }
}

const PLATFORM_NAMES = [
  ['muse.ai', 'Muse'], ['chatgpt.com', 'ChatGPT'], ['claude.ai', 'Claude'],
  ['gemini.google.com', 'Gemini'], ['cue.im', 'Cue'], ['doubao.com', '豆包'], ['grok.com', 'Grok'],
];

function autoName(url) {
  let base = '账号';
  try {
    const host = new URL(url).hostname;
    const hit = PLATFORM_NAMES.find(([d]) => host.includes(d));
    base = hit ? hit[1] : host.replace(/^www\./, '').split('.')[0];
  } catch { /* 默认名 */ }
  let n = accounts.filter((a) => a.url === url).length + 1;
  while (accounts.some((a) => a.name === `${base} ${n}号`)) n++;
  return `${base} ${n}号`;
}

function createAccount(input) {
  const url = String(input.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('网址必须以 http:// 或 https:// 开头');
  let proxy = String(input.proxy || '').trim();
  if (proxy) proxy = normalizeProxy(proxy);
  else if (settings.autoAssign) {
    const avail = availableProxies();
    if (avail.length) proxy = avail[0];
  }
  const account = {
    id: crypto.randomUUID(),
    name: String(input.name || '').trim() || autoName(url),
    url, proxy,
    color: input.color || '#4f7cff',
    fingerprintSeed: crypto.randomUUID(),
    geo: null,
    createdAt: Date.now(),
  };
  accounts.push(account);
  return account;
}

function registerIpc() {
  ipcMain.handle('accounts:list', () => publicState());

  ipcMain.handle('accounts:create', (_e, input) => {
    const account = createAccount(input);
    saveState();
    activate(account.id);
    return publicState();
  });

  ipcMain.handle('accounts:createBatch', (_e, input) => {
    const count = Math.max(1, Math.min(100, Number(input.count) || 1));
    const created = [];
    for (let i = 0; i < count; i++) created.push(createAccount({ url: input.url, color: input.color }));
    saveState();
    if (created.length) activate(created[0].id);
    return { ...publicState(), created: created.length, withProxy: created.filter((a) => a.proxy).length };
  });

  ipcMain.handle('accounts:update', async (_e, id, input) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('账号不存在');
    const newProxy = input.proxy ? normalizeProxy(input.proxy) : '';
    const proxyChanged = newProxy !== (account.proxy || '');
    const urlChanged = input.url && input.url !== account.url;
    account.name = String(input.name || account.name).trim() || account.name;
    account.url = String(input.url || account.url).trim();
    if (input.color) account.color = input.color;
    if (proxyChanged) await setAccountProxy(account, newProxy);
    saveState();
    if (views.has(id) && urlChanged && !proxyChanged) views.get(id).webContents.loadURL(account.url).catch(() => {});
    broadcast();
    return publicState();
  });

  ipcMain.handle('accounts:delete', async (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) return publicState();
    const view = views.get(id);
    if (view) {
      mainWindow.contentView.removeChildView(view);
      view.webContents.close();
      views.delete(id);
    }
    viewState.delete(id);
    lastUsed.delete(id);
    accounts = accounts.filter((a) => a.id !== id);
    if (activeId === id) activeId = accounts[0] ? accounts[0].id : null;
    saveState();
    const sess = accountSession(account);
    await sess.clearStorageData().catch(() => {});
    await sess.clearCache().catch(() => {});
    if (activeId) activate(activeId); else { layoutViews(); broadcast(); }
    return publicState();
  });

  ipcMain.handle('accounts:reorder', (_e, orderedIds) => {
    const map = new Map(accounts.map((a) => [a.id, a]));
    const next = orderedIds.map((id) => map.get(id)).filter(Boolean);
    for (const a of accounts) if (!next.includes(a)) next.push(a);
    accounts = next;
    saveState();
    broadcast();
  });

  ipcMain.on('accounts:activate', (_e, id) => activate(id));

  ipcMain.on('view:nav', (_e, action) => {
    const view = views.get(activeId);
    const account = accounts.find((a) => a.id === activeId);
    if (!view || !account) return;
    const wc = view.webContents;
    if (action === 'back') (wc.navigationHistory ? wc.navigationHistory.goBack() : wc.goBack());
    if (action === 'forward') (wc.navigationHistory ? wc.navigationHistory.goForward() : wc.goForward());
    if (action === 'reload') wc.reload();
    if (action === 'home') wc.loadURL(account.url).catch(() => {});
    if (action === 'external') shell.openExternal(wc.getURL()).catch(() => {});
  });

  ipcMain.handle('accounts:clearData', async (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) return;
    const sess = accountSession(account);
    await sess.clearStorageData();
    await sess.clearCache();
    const view = views.get(id);
    if (view) view.webContents.loadURL(account.url).catch(() => {});
  });

  ipcMain.handle('accounts:testIp', async (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('账号不存在');
    ensureView(account);
    const result = await testExitIp(accountSession(account));
    const st = viewState.get(id) || {};
    st.exitIp = result.ip;
    viewState.set(id, st);
    if (account.proxy) {
      poolStatus.set(normalizeProxy(account.proxy), { ok: true, ip: result.ip, ms: result.ms, checkedAt: Date.now() });
    }
    broadcast();
    lookupGeo(account).catch(() => {});
    return result;
  });

  ipcMain.handle('proxy:test', async (_e, proxyStr) => {
    const normalized = proxyStr ? normalizeProxy(proxyStr) : '';
    const r = await testOneProxy(normalized);
    if (!r.ok) throw new Error('连不上（代理无响应或账密错误）');
    return { ip: r.ip, ms: r.ms };
  });

  ipcMain.handle('pool:import', (_e, text) => {
    const { proxies, invalid } = parseProxyList(text);
    const existing = new Set(proxyPool);
    let added = 0;
    for (const p of proxies) {
      if (!existing.has(p)) { proxyPool.push(p); existing.add(p); added++; }
    }
    let autoAssigned = 0;
    for (const account of accounts) {
      if (account.proxy) continue;
      const avail = availableProxies();
      if (!avail.length) break;
      account.proxy = avail[0];
      account.geo = null;
      autoAssigned++;
      if (views.has(account.id)) {
        applyProxy(accountSession(account), account.proxy)
          .then(() => views.get(account.id).webContents.reload())
          .catch(() => {});
      }
    }
    saveState();
    broadcast();
    return { added, duplicates: proxies.length - added, invalid, total: proxyPool.length, autoAssigned };
  });

  ipcMain.handle('pool:remove', (_e, proxy) => {
    proxyPool = proxyPool.filter((p) => p !== proxy);
    poolStatus.delete(proxy);
    saveState();
    broadcast();
    return publicState();
  });

  ipcMain.handle('pool:clearUnused', () => {
    const used = usedProxyMap();
    const before = proxyPool.length;
    proxyPool = proxyPool.filter((p) => used.has(p));
    saveState();
    broadcast();
    return { removed: before - proxyPool.length, ...publicState() };
  });

  ipcMain.handle('pool:testAll', async () => {
    const list = [...proxyPool];
    let done = 0;
    const queue = [...list];
    async function worker() {
      while (queue.length) {
        const p = queue.shift();
        poolStatus.set(p, await testOneProxy(p));
        done++;
        if (done % 4 === 0 || done === list.length) broadcast();
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, list.length || 1) }, worker));
    broadcast();
    const ok = list.filter((p) => poolStatus.get(p) && poolStatus.get(p).ok).length;
    return { total: list.length, ok, fail: list.length - ok, ...publicState() };
  });

  ipcMain.handle('pool:assign', async (_e, mode) => {
    let assigned = 0;
    if (mode === 'all') {
      const candidates = [...new Set([
        ...availableProxies(),
        ...accounts.map((a) => a.proxy).filter(Boolean).map(normalizeProxy),
      ])].sort((a, b) => {
        const [ra, ma] = proxyRank(a); const [rb, mb] = proxyRank(b);
        return ra - rb || ma - mb;
      });
      for (let i = 0; i < accounts.length && i < candidates.length; i++) {
        if (accounts[i].proxy !== candidates[i]) {
          await setAccountProxy(accounts[i], candidates[i]);
          assigned++;
        }
      }
    } else {
      for (const account of accounts) {
        if (account.proxy) continue;
        const avail = availableProxies();
        if (!avail.length) break;
        await setAccountProxy(account, avail[0]);
        assigned++;
      }
    }
    saveState();
    broadcast();
    return { assigned, stillEmpty: accounts.filter((a) => !a.proxy).length, ...publicState() };
  });

  ipcMain.handle('pool:swap', async (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('账号不存在');
    const avail = availableProxies(account.proxy ? normalizeProxy(account.proxy) : null);
    if (!avail.length) throw new Error('代理池里没有空闲代理了，先导入更多');
    await setAccountProxy(account, avail[0]);
    saveState();
    broadcast();
    return { proxyMasked: maskProxy(account.proxy), ...publicState() };
  });

  ipcMain.handle('accounts:regenFingerprint', async (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('账号不存在');
    account.fingerprintSeed = crypto.randomUUID();
    saveState();
    if (views.has(id)) {
      await applyFingerprint(views.get(id).webContents, account);
      views.get(id).webContents.reload();
    }
    broadcast();
    return publicState();
  });

  ipcMain.handle('settings:setAutoAssign', (_e, value) => {
    settings.autoAssign = !!value;
    saveState();
    broadcast();
    return publicState();
  });

  ipcMain.on('layout:sidebar', (_e, width) => {
    sidebarWidth = Math.max(0, Math.min(480, Number(width) || 0));
    layoutViews();
  });
}

function createWindow() {
  const bounds = settings.windowBounds || {};
  mainWindow = new BrowserWindow({
    width: bounds.width || 1440, height: bounds.height || 920,
    x: bounds.x, y: bounds.y,
    minWidth: 900, minHeight: 600,
    autoHideMenuBar: true, backgroundColor: '#101318',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('resize', layoutViews);

  let saveTimer = null;
  const rememberBounds = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!mainWindow.isDestroyed() && !mainWindow.isMinimized()) {
        settings.windowBounds = mainWindow.getBounds();
        saveState();
      }
    }, 500);
  };
  mainWindow.on('resize', rememberBounds);
  mainWindow.on('move', rememberBounds);

  mainWindow.webContents.on('before-input-event', handleShortcut);
  mainWindow.webContents.once('did-finish-load', () => {
    if (activeId && accounts.some((a) => a.id === activeId)) activate(activeId);
    else broadcast();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    loadState();
    registerIpc();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
