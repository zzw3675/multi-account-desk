'use strict';

const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, safeStorage, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseProxy, toProxyRules, maskProxy, normalizeProxy, parseProxyList } = require('./proxy');
const { buildProfile, buildFingerprintScript, localeForCountry, acceptLanguage } = require('./fingerprint');
const { isNodeLink, parseNode } = require('./nodes');
const { spawn } = require('node:child_process');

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

process.on('uncaughtException', (err) => {
  try {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'crash.log'), `[${new Date().toISOString()}] ${err.stack || err}\n`);
  } catch { /* ignore */ }
});
app.on('child-process-gone', (_e, details) => {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'crash.log'),
      `[${new Date().toISOString()}] child-process-gone ${JSON.stringify(details)}\n`);
  } catch { /* ignore */ }
});
// 用着用着闪退且无 crash.log，多为 GPU 进程崩溃带走主进程：关硬件加速保稳
app.disableHardwareAcceleration();
const SIDEBAR_DEFAULT = 292;
const TOOLBAR_HEIGHT = 58;
const MAX_ALIVE_VIEWS = 6;

let mainWindow = null;
let modalOpen = false;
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
    accounts = (data.accounts || []).map((a) => ({ ...a, proxy: decryptText(a.proxyEnc), proxyEnc: undefined, password: decryptText(a.passwordEnc), passwordEnc: undefined }));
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
      id: a.id, name: a.name, url: a.url, color: a.color, note: a.note || '', tags: a.tags || [], quota: a.quota || '', quotaReset: a.quotaReset || '', createdAt: a.createdAt,
      fingerprintSeed: a.fingerprintSeed, geo: a.geo || null,
      proxyEnc: encryptText(a.proxy || ''),
      username: a.username || '', passwordEnc: encryptText(a.password || ''),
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
    settings: { autoAssign: settings.autoAssign, fingerprint: settings.fingerprint !== false, density: settings.density || 'comfort', theme: settings.theme || 'violet' },
    accounts: accounts.map((a) => ({
      id: a.id, name: a.name, url: a.url, color: a.color, note: a.note || '', tags: a.tags || [], quota: a.quota || '', quotaReset: a.quotaReset || '',
      hasProxy: !!a.proxy, username: a.username || '', hasCreds: !!(a.username && a.password), proxyMasked: a.proxy ? maskProxy(a.proxy) : '',
      state: viewState.get(a.id) || null,
      fingerprint: (() => { const f = profileFor(a); return {
        screen: `${f.screen.width}x${f.screen.height}`, cores: f.hardwareConcurrency,
        memory: f.deviceMemory, gpu: f.gpuRenderer, timezone: f.timezone, locale: f.locale,
      }; })(),
    })),
    pool: proxyPool.map((p, i) => ({
      index: i,
      masked: maskProxy(p),
      usedBy: used.has(p) ? used.get(p).name : null,
      usedById: used.has(p) ? used.get(p).id : null,
      status: poolStatus.get(p) || null,
      useCount: (settings.proxyUseCount || {})[p] || 0,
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
function chromeMajor() { return String(process.versions.chrome || '130').split('.')[0]; }
const fpScriptIds = new Map();
async function applyFingerprint(wc, account) {
  try { wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); } catch { /* 老版本忽略 */ }
  if (settings.fingerprint === false) {
    // 关指纹：不挂 CDP、不注入，Cloudflare Turnstile 等验证更容易过
    try { if (wc.debugger.isAttached()) wc.debugger.detach(); } catch { /* ignore */ }
    return;
  }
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
          { brand: 'Chromium', version: chromeMajor() },
          { brand: 'Google Chrome', version: chromeMajor() },
          { brand: 'Not?A_Brand', version: '99' },
        ],
        fullVersion: process.versions.chrome || chromeMajor() + '.0.0.0',
        platform: 'Windows',
        platformVersion: '15.0.0',
        architecture: 'x86',
        model: '',
        mobile: false,
        bitness: '64',
      },
    });
    const oldId = fpScriptIds.get(wc.id);
    if (oldId) await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: oldId });
    // 不再注入 JS 改 Canvas/WebGL/Audio：注入层改出来的指纹自相矛盾，
    // Cloudflare Turnstile 一查一个准。只保留 CDP 层的时区/语言/UA，
    // 这三样跟出口 IP 一致才是真画像；隔离靠独立 session + 一号一代理。
    fpScriptIds.delete(wc.id);
  } catch { /* CDP 不可用时页面仍可正常使用 */ }
}

// 查代理出口 IP 的地理位置，让时区/语言跟出口一致（IP 在纽约、时区在上海是最典型的异常画像）
async function lookupGeo(account) {
  if (!account.proxy) return false;
  try {
    const sess = accountSession(account);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 10000);
    const res = await sess.fetch('https://ipwho.is/', { signal: ctl.signal }).finally(() => clearTimeout(timer));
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

let singboxProc = null;
let singboxConfigHash = '';
function singboxExe() {
  if (process.env.SINGBOX_PATH) return process.env.SINGBOX_PATH;
  if (app.isPackaged) return path.join(process.resourcesPath, 'sing-box.exe');
  return path.join(__dirname, '..', 'resources', process.platform === 'win32' ? 'sing-box.exe' : 'sing-box');
}
function nodePortFor(link) {
  settings.nodePorts = settings.nodePorts || {};
  if (!settings.nodePorts[link]) {
    const used = new Set(Object.values(settings.nodePorts));
    let port = 31000;
    while (used.has(port)) port++;
    settings.nodePorts[link] = port;
    saveState();
  }
  return settings.nodePorts[link];
}
let singboxLock = Promise.resolve();
function ensureSingBox(extraLink) {
  const run = () => ensureSingBoxInner(extraLink);
  singboxLock = singboxLock.then(run, run);
  return singboxLock;
}
async function ensureSingBoxInner(extraLink) {
  const links = [...new Set([
    ...proxyPool.filter(isNodeLink),
    ...accounts.map((a) => a.proxy).filter(isNodeLink),
    ...(extraLink && isNodeLink(extraLink) ? [extraLink] : []),
  ])];
  if (!links.length) return;
  const cfg = {
    log: { level: 'warn' },
    inbounds: links.map((l, i) => ({ type: 'socks', tag: 'in-' + i, listen: '127.0.0.1', listen_port: nodePortFor(l) })),
    outbounds: [...links.map((l, i) => parseNode(l, 'out-' + i)), { type: 'direct', tag: 'direct' }],
    route: { rules: links.map((_, i) => ({ inbound: 'in-' + i, outbound: 'out-' + i })), final: 'direct' },
  };
  const text = JSON.stringify(cfg);
  const hash = crypto.createHash('sha256').update(text).digest('hex');
  if (singboxProc && hash === singboxConfigHash) return;
  const cfgPath = path.join(app.getPath('userData'), 'singbox.json');
  fs.writeFileSync(cfgPath, text, 'utf8');
  if (singboxProc) { try { singboxProc.kill(); } catch { /* ignore */ } singboxProc = null; }
  singboxConfigHash = hash;
  singboxProc = spawn(singboxExe(), ['run', '-c', cfgPath], { windowsHide: true });
  singboxProc.on('error', (e) => toast('sing-box 内核启动失败：' + e.message));
  singboxProc.stderr.on('data', () => {});
  await new Promise((r) => setTimeout(r, 600));
}
app.on('before-quit', () => { if (singboxProc) { try { singboxProc.kill(); } catch { /* ignore */ } } });

async function applyProxy(sess, proxyStr) {
  if (isNodeLink(proxyStr)) {
    await ensureSingBox(proxyStr);
    const port = nodePortFor(String(proxyStr).trim());
    await sess.setProxy({ mode: 'fixed_servers', proxyRules: `socks=127.0.0.1:${port}`, proxyBypassRules: '<local>' });
    return { scheme: 'socks5', host: '127.0.0.1', port, username: '', password: '' };
  }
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
  const next = proxyStr ? normalizeProxy(proxyStr) : '';
  if (next && next !== account.proxy) {
    settings.proxyUseCount = settings.proxyUseCount || {};
    settings.proxyUseCount[next] = (settings.proxyUseCount[next] || 0) + 1;
  }
  account.proxy = next;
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
  } else if ((mod && input.key.toLowerCase() === 'b') || input.key === 'Escape') {
    // 逃生通道：页面卡死/弹窗状态乱了也能回到侧边栏
    event.preventDefault();
    modalOpen = false;
    layoutViews();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ui:escape');
  } else if (input.key === 'F5' || (mod && input.key.toLowerCase() === 'r')) {
    const view = views.get(activeId);
    if (view) { event.preventDefault(); view.webContents.reload(); }
  }
}

async function autofillCreds(wc, account) {
  if (!account.username || !account.password) return false;
  if (!/^https:\/\//i.test(wc.getURL())) return false;
  const creds = JSON.stringify({ u: account.username, p: account.password });
  // 两步登录（先邮箱后密码，如 Hark）也要填：没密码框时先填用户名，
  // 并挂 MutationObserver 等密码框出现再填密码；只填空框、不自动提交
  const script = `(() => {
    const creds = ${creds};
    const set = (el, v) => {
      const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (desc && desc.set) desc.set.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const visible = (i) => !i.disabled && i.getClientRects().length > 0;
    const fill = () => {
      let did = false;
      const pw = [...document.querySelectorAll('input[type="password"]')].find(visible);
      const inputs = [...document.querySelectorAll('input')].filter((i) =>
        ['text','email','tel',''].includes(i.type) && visible(i));
      const hinted = inputs.find((i) => /email|user|phone|account|邮箱|账号|手机/i.test(
        (i.placeholder || '') + ' ' + (i.autocomplete || '') + ' ' + (i.name || '') + ' ' + (i.id || '')));
      let user = hinted;
      if (!user && pw) user = inputs.filter((i) => i.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
      if (!user && inputs.length === 1) user = inputs[0];
      if (user && !user.value) { set(user, creds.u); did = true; }
      if (pw && !pw.value) { set(pw, creds.p); did = true; }
      return did;
    };
    const first = fill();
    if (!window.__madCredWatch) {
      window.__madCredWatch = true;
      let tries = 0;
      const obs = new MutationObserver(() => { if (fill() || ++tries > 200) { /* keep watching for step 2 */ } });
      obs.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(() => { obs.disconnect(); window.__madCredWatch = false; }, 120000);
    }
    return first;
  })()`;
  return wc.executeJavaScript(script).catch(() => false);
}

function wireWebContents(wc, account) {
  wc.setUserAgent(chromeUA());
  applyFingerprint(wc, account);
  wc.on('before-input-event', handleShortcut);
  wc.on('render-process-gone', (_e, details) => {
    try {
      fs.appendFileSync(path.join(app.getPath('userData'), 'crash.log'),
        `[${new Date().toISOString()}] render-process-gone ${account.name} ${JSON.stringify(details)}\n`);
    } catch { /* ignore */ }
    if (!wc.isDestroyed()) wc.reload();
  });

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
  wc.on('did-finish-load', () => {
    autofillCreds(wc, account).catch(() => {});
    let n = 0;
    const timer = setInterval(() => {
      if (++n > 10 || wc.isDestroyed()) { clearInterval(timer); return; }
      autofillCreds(wc, account).catch(() => {});
    }, 1000);
  });
  wc.on('did-fail-load', (_e, code, desc, _url, isMain) => {
    if (isMain && code !== -3) toast(`页面加载失败（${desc}），可点刷新或切其他账号，Ctrl+B 回侧边栏`);
  });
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
    callback(permission === 'clipboard-sanitized-write');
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

  // 先等代理和指纹生效再加载，杜绝首屏直连漏真实 IP / 无指纹裸奔
  (async () => {
    try { await applyProxy(sess, account.proxy); }
    catch (err) { toast(`代理设置失败（${account.name}）：${err.message}`); return; }
    await applyFingerprint(view.webContents, account).catch(() => {});
    if (!view.webContents.isDestroyed()) view.webContents.loadURL(account.url).catch(() => {});
  })();
  return view;
}

function layoutViews() {
  if (!mainWindow) return;
  const [w, h] = mainWindow.getContentSize();
  for (const [id, view] of views) {
    const visible = id === activeId && !modalOpen;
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

const testSessions = new Map(); // session -> proxyStr（测活临时 session 供账密）
app.on('login', (event, webContents, _request, authInfo, callback) => {
  if (!authInfo.isProxy || !webContents) return;
  const testProxy = testSessions.get(webContents.session);
  if (testProxy) {
    const parsed = parseProxy(testProxy);
    if (parsed && parsed.username) { event.preventDefault(); callback(parsed.username, parsed.password); return; }
  }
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
  testSessions.set(sess, proxyStr);
  try {
    await applyProxy(sess, proxyStr);
    const r = await testExitIp(sess, timeoutMs);
    return { ok: true, ip: r.ip, ms: r.ms, checkedAt: Date.now() };
  } catch {
    return { ok: false, checkedAt: Date.now() };
  } finally {
    testSessions.delete(sess);
    await sess.clearStorageData().catch(() => {});
    await sess.clearCache().catch(() => {});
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
    note: String(input.note || '').trim(),
    tags: Array.isArray(input.tags) ? input.tags : [],
    quota: String(input.quota || ''), quotaReset: String(input.quotaReset || '').trim(),
    username: String(input.username || '').trim(), password: String(input.password || ''),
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

  ipcMain.handle('accounts:getProxy', (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    return account ? (account.proxy || '') : '';
  });

  ipcMain.handle('accounts:getCreds', (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    return account ? { username: account.username || '', password: account.password || '' } : { username: '', password: '' };
  });

  ipcMain.handle('accounts:create', (_e, input) => {
    const account = createAccount(input);
    saveState();
    activate(account.id);
    return publicState();
  });

  ipcMain.handle('accounts:createBatch', (_e, input) => {
    const creds = Array.isArray(input.creds) ? input.creds.slice(0, 200) : [];
    const count = creds.length || Math.max(1, Math.min(100, Number(input.count) || 1));
    const created = [];
    for (let i = 0; i < count; i++) {
      const c = creds[i] || {};
      created.push(createAccount({ url: input.url, color: input.color,
        name: c.username ? undefined : undefined,
        username: c.username || '', password: c.password || '' }));
    }
    saveState();
    if (created.length) activate(created[0].id);
    return { ...publicState(), created: created.length, withProxy: created.filter((a) => a.proxy).length };
  });

  ipcMain.handle('accounts:update', async (_e, id, input) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('账号不存在');
    const newProxy = input.proxy ? normalizeProxy(input.proxy) : '';
    const proxyChanged = newProxy !== (account.proxy || '');
    if (input.url && !/^https?:\/\//i.test(String(input.url).trim())) throw new Error('网址必须以 http:// 或 https:// 开头');
    const urlChanged = input.url && input.url !== account.url;
    account.name = String(input.name || account.name).trim() || account.name;
    account.url = String(input.url || account.url).trim();
    if (input.color) account.color = input.color;
    if (input.note !== undefined) account.note = String(input.note).trim();
    if (input.tags !== undefined) account.tags = Array.isArray(input.tags) ? input.tags.slice(0, 12) : [];
    if (input.quota !== undefined) account.quota = String(input.quota);
    if (input.quotaReset !== undefined) account.quotaReset = String(input.quotaReset).trim();
    if (input.username !== undefined) account.username = String(input.username).trim();
    if (input.password !== undefined) account.password = String(input.password);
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
    if (action === 'autofill') {
      autofillCreds(wc, account).then((ok) => toast(ok ? '已自动填入用户名和密码' : '没找到登录框，或该账号没存账密'));
    }
    if (action === 'external' && /^https?:\/\//i.test(wc.getURL())) shell.openExternal(wc.getURL()).catch(() => {});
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

  ipcMain.handle('pool:remove', (_e, index) => {
    const proxy = proxyPool[Number(index)];
    if (proxy) poolStatus.delete(proxy);
    proxyPool = proxyPool.filter((_p, i) => i !== Number(index));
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

  ipcMain.handle('pool:assignOne', async (_e, index, accountId) => {
    const account = accounts.find((a) => a.id === accountId);
    if (!account) throw new Error('先在侧边栏选一个账号');
    const proxy = proxyPool[index];
    if (!proxy) throw new Error('代理不存在');
    const holder = accounts.find((a) => a.id !== accountId && a.proxy && normalizeProxy(a.proxy) === proxy);
    if (holder) throw new Error(`这条已被「${holder.name}」占用，先给它换一条`);
    await setAccountProxy(account, proxy);
    saveState();
    broadcast();
    return publicState();
  });

  ipcMain.handle('pool:swap', async (_e, id) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) throw new Error('账号不存在');
    const avail = availableProxies(account.proxy ? normalizeProxy(account.proxy) : null);
    if (!avail.length) throw new Error('代理池里没有空闲代理了，先导入更多');
    // 不随机：按池子顺序，换到当前代理后面第一条空闲的，到底了绕回开头
    const curIdx = account.proxy ? proxyPool.indexOf(normalizeProxy(account.proxy)) : -1;
    const ordered = [...avail].sort((a, b) => proxyPool.indexOf(a) - proxyPool.indexOf(b));
    const next = ordered.find((p) => proxyPool.indexOf(p) > curIdx) || ordered[0];
    await setAccountProxy(account, next);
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

  ipcMain.handle('settings:setFingerprint', async (_e, value) => {
    settings.fingerprint = !!value;
    saveState();
    for (const [id, view] of views) {
      const acc = accounts.find((a) => a.id === id);
      if (acc && !view.webContents.isDestroyed()) {
        await applyFingerprint(view.webContents, acc).catch(() => {});
        view.webContents.reload();
      }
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


  ipcMain.handle('data:backup', async () => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择备份存放位置（会在里面新建一个备份文件夹）',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true };
    saveState();
    await flushAllSessions();
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const dest = path.join(picked.filePaths[0], `MultiAccountDesk-backup-${stamp}`);
    const userData = app.getPath('userData');
    fs.mkdirSync(dest, { recursive: true });
    fs.copyFileSync(storePath(), path.join(dest, 'accounts.json'));
    const partitions = path.join(userData, 'Partitions');
    if (fs.existsSync(partitions)) copyDir(partitions, path.join(dest, 'Partitions'));
    fs.writeFileSync(path.join(dest, 'backup-info.json'), JSON.stringify({
      app: 'Multi-Account Desk', version: app.getVersion(), createdAt: new Date().toISOString(),
      accounts: accounts.length,
      note: '含全部账号登录态与代理（代理账密经本机 DPAPI 加密，换电脑需重填）。恢复：软件里点「恢复」选这个文件夹。',
    }, null, 2));
    return { ok: true, dest, accounts: accounts.length };
  });

  ipcMain.handle('data:restore', async () => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择备份文件夹（MultiAccountDesk-backup-…）',
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, cancelled: true };
    const src = picked.filePaths[0];
    const stateFile = path.join(src, 'accounts.json');
    if (!fs.existsSync(stateFile)) return { ok: false, error: '这个文件夹里没有 accounts.json，不是有效的备份' };
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return { ok: false, error: '备份的 accounts.json 已损坏' }; }
    if (!Array.isArray(parsed.accounts)) return { ok: false, error: '备份格式不对' };
    const badUrls = parsed.accounts.filter((a) => !/^https?:\/\//i.test(String(a.url || ''))).length;
    if (badUrls) return { ok: false, error: `备份里有 ${badUrls} 个账号网址不合法（非 http/https），已拒绝恢复` };
    const confirm = await dialog.showMessageBox(mainWindow, {
      type: 'warning', buttons: ['恢复并重启', '取消'], defaultId: 1, cancelId: 1,
      message: `恢复这份备份？里面有 ${parsed.accounts.length} 个账号。`,
      detail: '当前账号数据会被备份覆盖（恢复前会自动另存一份当前数据到 data-before-restore 文件夹）。恢复后软件自动重启。',
    });
    if (confirm.response !== 0) return { ok: false, cancelled: true };
    const userData = app.getPath('userData');
    // 当前数据留底
    try {
      const keep = path.join(path.dirname(userData), 'data-before-restore');
      fs.mkdirSync(keep, { recursive: true });
      if (fs.existsSync(storePath())) fs.copyFileSync(storePath(), path.join(keep, 'accounts.json'));
      const cur = path.join(userData, 'Partitions');
      if (fs.existsSync(cur)) copyDir(cur, path.join(keep, 'Partitions'));
    } catch { /* 留底失败不阻断恢复 */ }
    for (const view of views.values()) { try { view.webContents.close(); } catch { /* ignore */ } }
    views.clear();
    fs.copyFileSync(stateFile, storePath());
    const srcParts = path.join(src, 'Partitions');
    const dstParts = path.join(userData, 'Partitions');
    if (fs.existsSync(srcParts)) {
      fs.rmSync(dstParts, { recursive: true, force: true });
      copyDir(srcParts, dstParts);
    }
    app.relaunch();
    app.exit(0);
    return { ok: true };
  });

  async function fetchLatestRelease() {
    try {
      const res = await fetch('https://api.github.com/repos/zzw3675/multi-account-desk/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'MultiAccountDesk' },
      });
      if (!res.ok) return { ok: false, error: `GitHub 返回 ${res.status}` };
      const rel = await res.json();
      const latest = String(rel.tag_name || '').replace(/^v/, '');
      const current = app.getVersion();
      const cmp = (a, b) => {
        const pa = a.split('.').map(Number); const pb = b.split('.').map(Number);
        for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
        return 0;
      };
      const zip = (rel.assets || []).find((a) => a.name === 'MultiAccountDesk-portable.zip');
      return {
        ok: true, current, latest, newer: !!latest && cmp(latest, current) > 0,
        url: rel.html_url,
        assetUrl: zip ? zip.browser_download_url : null,
        assetDigest: zip ? String(zip.digest || '').replace(/^sha256:/, '') : null,
        assetSize: zip ? zip.size : null,
      };
    } catch (e) {
      return { ok: false, error: '连不上 GitHub，检查网络或代理' };
    }
  }
  ipcMain.handle('app:checkUpdate', () => fetchLatestRelease());

  // 自动更新（Windows 绿色版）：下载 zip → 校验 SHA-256 → 解压暂存 →
  // 写更新脚本等本进程退出后覆盖程序文件（排除 data/）→ 自动重启。
  // 账号数据在 data/ 里，全程不动；代理分配也不受影响。
  ipcMain.handle('app:downloadUpdate', async () => {
    if (process.platform !== 'win32' || !app.isPackaged) {
      return { ok: false, error: '自动更新只支持 Windows 绿色版，已为你打开下载页' };
    }
    // 不信任渲染进程传参：主进程自己查最新版、自己比对版本、防降级
    const info = await fetchLatestRelease();
    if (!info.ok) return info;
    if (!info.newer) return { ok: false, error: '已经是最新版' };
    if (!/^https:\/\/github\.com\/zzw3675\/multi-account-desk\/releases\/download\//.test(info.assetUrl || '')) {
      return { ok: false, error: '更新包地址不合法' };
    }
    if (!info.assetDigest) return { ok: false, error: '更新包缺少校验值，已放弃自动更新，请手动下载' };
    // 确认框由渲染进程的应用内弹窗完成，不再弹 Windows 原生框
    const progress = (phase, percent) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:progress', { phase, percent });
        mainWindow.setProgressBar(percent >= 0 && percent < 100 ? percent / 100 : -1);
      }
    };
    try {
      progress(`正在下载 v${info.latest}`, 0);
      const total = info.assetSize || 0;
      const startedAt = Date.now();
      let received = 0; let lastPct = -1;
      const onChunk = (n) => {
        received += n;
        const pct = total ? Math.floor(received / total * 100) : -1;
        if (pct !== lastPct) {
          lastPct = pct;
          const secs = Math.max(1, (Date.now() - startedAt) / 1000);
          const speed = (received / 1048576 / secs).toFixed(1);
          progress(`正在下载 v${info.latest}（${(received/1048576).toFixed(0)}/${(total/1048576).toFixed(0)} MB · ${speed} MB/s）`, pct);
        }
      };
      // 多连接分片下载：GitHub 单连接在国内慢，6 路并行拉满带宽；不支持 Range 时退回单连接
      let buf = null;
      const PARTS = 16;
      if (total > 8 * 1048576) {
        try {
          const partSize = Math.ceil(total / PARTS);
          const buffers = await Promise.all(Array.from({ length: PARTS }, async (_, i) => {
            const start = i * partSize;
            const end = Math.min(total - 1, start + partSize - 1);
            const r = await fetch(info.assetUrl, { headers: { 'User-Agent': 'MultiAccountDesk', Range: `bytes=${start}-${end}` } });
            if (r.status !== 206) throw new Error('no-range');
            const chunks = [];
            const reader = r.body.getReader();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks.push(Buffer.from(value)); onChunk(value.length);
            }
            return Buffer.concat(chunks);
          }));
          buf = Buffer.concat(buffers);
          if (buf.length !== total) buf = null;
        } catch { buf = null; received = 0; lastPct = -1; }
      }
      if (!buf) {
        const res = await fetch(info.assetUrl, { headers: { 'User-Agent': 'MultiAccountDesk' } });
        if (!res.ok) { progress('', -1); return { ok: false, error: `下载失败，GitHub 返回 ${res.status}` }; }
        const chunks = [];
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(Buffer.from(value)); onChunk(value.length);
        }
        buf = Buffer.concat(chunks);
      }
      progress('正在校验更新包', 100);
      const hash = crypto.createHash('sha256').update(buf).digest('hex');
      if (hash !== info.assetDigest) { progress('', -1); return { ok: false, error: '更新包校验不通过，已放弃更新，当前版本不受影响' }; }
      const appDir = path.dirname(app.getPath('exe'));
      const staging = path.join(appDir, '.update-staging');
      fs.rmSync(staging, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
      const zipPath = path.join(staging, 'update.zip');
      fs.writeFileSync(zipPath, buf);
      progress('下载完成，正在解压', 100);
      const { execFileSync } = require('node:child_process');
      execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${staging.replace(/'/g, "''")}' -Force`],
        { timeout: 180000 });
      const inner = path.join(staging, 'MultiAccountDesk-portable');
      const srcDir = fs.existsSync(inner) ? inner : staging;
      const bat = path.join(staging, 'apply-update.bat');
      fs.writeFileSync(bat, [
        '@echo off',
        'chcp 65001 >nul',
        `set "SRC=${srcDir}"`,
        `set "DST=${appDir}"`,
        ':wait',
        `tasklist /FI "PID eq ${process.pid}" 2>nul | find "${process.pid}" >nul && (timeout /t 1 /nobreak >nul & goto wait)`,
        'robocopy "%SRC%" "%DST%" /E /XD data .update-staging /NFL /NDL /NJH /NJS >nul',
        'start "" "%DST%\\MultiAccountDesk.exe"',
        'rmdir /s /q "%DST%\\.update-staging"',
      ].join('\r\n'));
      const { spawn } = require('node:child_process');
      spawn('cmd.exe', ['/c', bat], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      toast('更新已准备好，软件将重启…');
      setTimeout(() => app.exit(0), 600);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: '更新失败：' + (e && e.message ? e.message : e) + '。当前版本不受影响，可手动下载。' };
    }
  });

  ipcMain.handle('app:openRelease', async (_e, url) => {
    if (/^https:\/\/github\.com\/zzw3675\/multi-account-desk\//.test(url || '')) await shell.openExternal(url);
    return { ok: true };
  });

  ipcMain.handle('settings:setDensity', (_e, value) => {
    settings.density = ['compact', 'comfort', 'roomy'].includes(value) ? value : 'comfort';
    saveState();
    broadcast();
    return publicState();
  });

  ipcMain.handle('settings:setTheme', (_e, value) => {
    settings.theme = ['violet', 'ocean', 'mint', 'sunset', 'graphite', 'cream'].includes(value) ? value : 'violet';
    saveState();
    broadcast();
    return publicState();
  });

  ipcMain.on('layout:modal', (_e, open) => { modalOpen = !!open; layoutViews(); });
  ipcMain.on('layout:sidebar', (_e, width) => {
    sidebarWidth = Math.max(0, Math.min(480, Number(width) || 0));
    layoutViews();
  });
}


// ---------- 备份 / 恢复 / 检查更新 ----------
const BACKUP_SKIP = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'ShaderCache', 'blob_storage', 'Crashpad']);
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (BACKUP_SKIP.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) { try { fs.copyFileSync(s, d); } catch { /* 占用中的文件跳过 */ } }
  }
}
async function flushAllSessions() {
  for (const a of accounts) {
    try {
      const sess = session.fromPartition(`persist:account-${a.id}`);
      sess.flushStorageData();
      await sess.cookies.flushStore();
    } catch { /* ignore */ }
  }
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
