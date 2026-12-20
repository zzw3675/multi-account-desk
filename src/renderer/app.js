'use strict';

const $ = (id) => document.getElementById(id);
let accounts = [];
let pool = [];
let autoAssign = true;
let activeId = null;
let selectedId = null;
let editingId = null;
let toastTimer = null;
let activeTag = null;
let density = 'comfort';
let theme = 'violet';
const THEMES = [
  ['violet', '紫粉', 'linear-gradient(135deg,#8b7cf6,#e879c6)'],
  ['ocean', '深海蓝', 'linear-gradient(135deg,#3e9be9,#38d6c4)'],
  ['mint', '薄荷绿', 'linear-gradient(135deg,#34c98e,#a8d94e)'],
  ['sunset', '暖橙', 'linear-gradient(135deg,#f07f4f,#f2b04e)'],
  ['graphite', '石墨灰', 'linear-gradient(135deg,#8f9bb0,#c7cedb)'],
  ['cream', '奶油浅色', 'linear-gradient(135deg,#f7efe2,#e08a4c)'],
];
function renderThemeBar() {
  const bar = $('themeBar');
  bar.querySelectorAll('.theme-dot').forEach((e) => e.remove());
  for (const [key, label, bg] of THEMES) {
    const b = document.createElement('button');
    b.className = 'theme-dot' + (key === theme ? ' on' : '');
    b.title = label;
    b.style.background = bg;
    b.onclick = async () => { applyData(await window.api.setTheme(key)); toast('色系：' + label); };
    bar.append(b);
  }
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

function cleanErr(err) {
  return String(err && err.message || err).replace(/^Error invoking remote method '[^']+': Error: /, '');
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return url; }
}

function render() {
  const keyword = $('search').value.trim().toLowerCase();
  const list = $('accountList');
  list.innerHTML = '';

  renderTagBar();
  accounts
    .filter((a) => !activeTag || (a.tags || []).includes(activeTag))
    .filter((a) => !keyword || a.name.toLowerCase().includes(keyword) || hostOf(a.url).includes(keyword)
      || (a.tags || []).some((t) => t.toLowerCase().includes(keyword))
      || (a.note || '').toLowerCase().includes(keyword))
    .forEach((a) => {
      const row = document.createElement('div');
      row.className = 'account' + (a.id === activeId ? ' active' : '') + (a.id === selectedId ? ' selected' : '');
      row.draggable = true;
      row.dataset.id = a.id;

      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      avatar.style.background = a.color || '#4f7cff';
      avatar.textContent = (a.name || '?').trim().slice(0, 1).toUpperCase();

      const meta = document.createElement('div');
      meta.className = 'meta';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = a.name;
      const sub = document.createElement('div');
      sub.className = 'sub';
      const ip = a.state && a.state.exitIp ? ` · IP ${a.state.exitIp}` : '';
      const tz = a.fingerprint ? ` · ${a.fingerprint.timezone}` : '';
      sub.textContent = `${hostOf(a.url)}${ip}${tz}`;
      meta.append(name, sub);
      if (a.note || a.quota || a.quotaReset) {
        const noteLine = document.createElement('div');
        noteLine.className = 'note-line';
        const quotaText = { ok: '额度充足', low: '额度紧张', empty: '额度用完' }[a.quota] || '';
        const parts = [quotaText, a.quotaReset ? `刷新 ${a.quotaReset}` : '', a.note || ''].filter(Boolean);
        noteLine.textContent = parts.join(' · ');
        if (a.quota) noteLine.classList.add('quota-' + a.quota);
        noteLine.title = noteLine.textContent;
        meta.append(noteLine);
      }
      if ((a.tags || []).length) {
        const tagLine = document.createElement('div');
        tagLine.className = 'tag-line';
        for (const t of a.tags) {
          const chip = document.createElement('span');
          chip.className = 'tag-chip' + (t === activeTag ? ' on' : '');
          chip.textContent = t;
          chip.onclick = (e) => { e.stopPropagation(); activeTag = activeTag === t ? null : t; render(); };
          tagLine.append(chip);
        }
        meta.append(tagLine);
      }

      const badge = document.createElement('span');
      badge.className = 'badge' + (a.hasProxy ? ' proxy' : '');
      badge.textContent = (a.hasProxy ? '代理' : '直连') + (a.hasCreds ? ' 🔑' : '');
      badge.title = a.proxyMasked || '未绑定代理';

      const ops = document.createElement('div');
      ops.className = 'ops';
      const edit = document.createElement('button');
      edit.textContent = '编辑';
      edit.onclick = (e) => { e.stopPropagation(); openForm(a); };
      const swap = document.createElement('button');
      swap.textContent = '换IP';
      swap.title = '从代理池换一条空闲代理';
      swap.onclick = (e) => {
        e.stopPropagation();
        // 点换IP展开一长条空闲代理列表，自己选一条
        const existing = row.nextElementSibling;
        if (existing && existing.classList.contains('swap-list')) { existing.remove(); return; }
        document.querySelectorAll('.swap-list').forEach((el) => el.remove());
        const panel = document.createElement('div');
        panel.className = 'swap-list';
        const idle = pool.filter((x) => !x.usedBy || x.usedById === a.id);
        if (!idle.length) {
          panel.innerHTML = '<div class="swap-empty">没有空闲代理了，先去代理池导入</div>';
        }
        for (const item of idle) {
          const opt = document.createElement('button');
          opt.className = 'swap-opt' + (item.usedById === a.id ? ' current' : '');
          const st = item.status ? (item.status.ok ? `${item.status.ip} · ${item.status.ms}ms` : '不通') : '未测';
          opt.textContent = `${item.masked}  ·  ${st}${item.usedById === a.id ? '  ·  当前' : ''}`;
          opt.onclick = async (ev) => {
            ev.stopPropagation();
            try {
              applyData(await window.api.poolAssignOne(item.index, a.id));
              toast(`「${a.name}」已换代理：${item.masked}`);
            } catch (err) { toast(cleanErr(err)); }
          };
          panel.appendChild(opt);
        }
        row.after(panel);
      };
      const del = document.createElement('button');
      del.textContent = '删除';
      del.onclick = async (e) => {
        e.stopPropagation();
        if (await askConfirm(`删除账号「${a.name}」？其登录态和缓存会一并清除。`)) {
          const data = await window.api.remove(a.id);
          applyData(data);
          toast('已删除');
        }
      };
      ops.append(swap, edit, del);
      row.append(avatar, meta, badge, ops);
      row.onclick = () => { selectedId = a.id; render(); };
      row.ondblclick = () => { selectedId = a.id; window.api.activate(a.id); };

      row.addEventListener('dragstart', () => row.classList.add('dragging'));
      row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        const ids = [...list.querySelectorAll('.account')].map((el) => el.dataset.id);
        // 搜索过滤时只提交可见顺序会打乱全序，过滤状态下不保存排序
        if (!keyword && ids.length === accounts.length) window.api.reorder(ids);
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        const dragging = list.querySelector('.dragging');
        if (!dragging || dragging === row) return;
        const rect = row.getBoundingClientRect();
        const after = e.clientY > rect.top + rect.height / 2;
        list.insertBefore(dragging, after ? row.nextSibling : row);
      });

      list.appendChild(row);
    });

  const active = accounts.find((a) => a.id === activeId);
  $('empty').hidden = accounts.length > 0;
  const st = active && active.state;
  $('urlBar').textContent = st && st.url ? st.url : (active ? active.url : '未选择账号');
  $('urlBar').title = $('urlBar').textContent;
  $('backBtn').disabled = !(st && st.canGoBack);
  $('forwardBtn').disabled = !(st && st.canGoForward);
  const chip = $('exitIp');
  if (st && st.exitIp) {
    chip.hidden = false;
    chip.textContent = `出口 IP ${st.exitIp}`;
  } else {
    chip.hidden = true;
  }
}

function renderTagBar() {
  const bar = $('tagBar');
  const counts = new Map();
  for (const a of accounts) for (const t of (a.tags || [])) counts.set(t, (counts.get(t) || 0) + 1);
  bar.innerHTML = '';
  bar.hidden = counts.size === 0;
  if (!counts.size) { activeTag = null; return; }
  const all = document.createElement('button');
  all.className = 'tag-filter' + (!activeTag ? ' on' : '');
  all.textContent = `全部 ${accounts.length}`;
  all.onclick = () => { activeTag = null; render(); };
  bar.append(all);
  for (const [t, n] of [...counts.entries()].sort((x, y) => y[1] - x[1])) {
    const b = document.createElement('button');
    b.className = 'tag-filter' + (t === activeTag ? ' on' : '');
    b.textContent = `${t} ${n}`;
    b.onclick = () => { activeTag = activeTag === t ? null : t; render(); };
    bar.append(b);
  }
}

function applyData(data) {
  if (data.accounts) accounts = data.accounts;
  if (data.pool) pool = data.pool;
  if (data.settings) {
    autoAssign = !!data.settings.autoAssign;
    density = data.settings.density || 'comfort';
    document.body.className = document.body.className.replace(/density-\w+/g, '').replace(/theme-\w+/g, '').trim();
    document.body.classList.add('density-' + density);
    theme = data.settings.theme || 'violet';
    document.body.classList.add('theme-' + theme);
    renderThemeBar();
    const labels = { compact: '密度·紧凑', comfort: '密度·舒适', roomy: '密度·宽松' };
    $('densityBtn').textContent = labels[density] || '密度';
    $('fingerprintChk').checked = data.settings.fingerprint !== false;
  }
  if ('activeId' in data) activeId = data.activeId || null;
  render();
  renderPool();
}

function renderPool() {
  const used = pool.filter((x) => x.usedBy).length;
  const ok = pool.filter((x) => x.status && x.status.ok).length;
  const fail = pool.filter((x) => x.status && !x.status.ok).length;
  $('poolCount').textContent = pool.length ? `${pool.length} 条 · 空闲 ${pool.length - used}` : '空';
  $('poolStats').textContent = pool.length
    ? `共 ${pool.length} 条 · 已分配 ${used} · 空闲 ${pool.length - used} · 测活通过 ${ok} · 失败 ${fail}`
    : '池子是空的，先粘一堆代理导入';
  $('autoAssignChk').checked = autoAssign;
  const list = $('poolList');
  list.innerHTML = '';
  for (const item of pool) {
    const row = document.createElement('div');
    row.className = 'pool-item';
    const addr = document.createElement('span');
    addr.className = 'addr'; addr.textContent = item.masked; addr.title = item.masked;
    const who = document.createElement('span');
    who.className = 'who'; who.textContent = item.usedBy ? `→ ${item.usedBy}` : '空闲';
    const st = document.createElement('span');
    if (!item.status) { st.className = 'st-none'; st.textContent = '未测'; }
    else if (item.status.ok) { st.className = 'st-ok'; st.textContent = `${item.status.ip} · ${item.status.ms}ms`; }
    else { st.className = 'st-fail'; st.textContent = '不通'; }
    const pick = document.createElement('button');
    pick.textContent = '给当前号';
    pick.title = '把这条代理指定给侧边栏当前选中的账号';
    pick.disabled = !!item.usedBy && item.usedById !== activeId;
    pick.onclick = async () => {
      if (!activeId) { toast('先在侧边栏选一个账号'); return; }
      try {
        applyData(await window.api.poolAssignOne(item.index, activeId));
        toast('已指定这条代理给当前账号');
      } catch (err) { toast(cleanErr(err)); }
    };
    const del = document.createElement('button');
    del.textContent = '删';
    del.onclick = async () => applyData(await window.api.poolRemove(item.index));
    row.append(addr, who, st, pick, del);
    list.appendChild(row);
  }
}

// ---------- 弹窗（打开时藏原生网页视图，防被盖住） ----------
function setMask(id, open) {
  $(id).hidden = !open;
  const anyOpen = ['modalMask', 'poolMask', 'confirmMask', 'updateMask', 'settingsMask', 'batchMask'].some((m) => !$(m).hidden);
  window.api.setModalOpen(anyOpen);
}
let confirmResolve = null;
function askConfirm(text) {
  $('confirmText').textContent = text;
  setMask('confirmMask', true);
  $('confirmOk').focus();
  return new Promise((r) => { confirmResolve = r; });
}
$('confirmOk').addEventListener('click', () => { setMask('confirmMask', false); confirmResolve && confirmResolve(true); });
$('confirmCancel').addEventListener('click', () => { setMask('confirmMask', false); confirmResolve && confirmResolve(false); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('confirmMask').hidden) $('confirmCancel').click();
  else if (!$('modalMask').hidden) closeForm();
  else if (!$('poolMask').hidden) setMask('poolMask', false);
});

// ---------- 表单 ----------

function openForm(account) {
  editingId = account ? account.id : null;
  $('formTitle').textContent = account ? '编辑账号' : '新增账号';
  $('fName').value = account ? account.name : '';
  $('fUrl').value = account ? account.url : $('fPreset').value === 'custom' ? '' : $('fPreset').value;
  $('fProxy').value = '';
  if (account) window.api.getProxy(account.id).then((v) => { if (editingId === account.id) $('fProxy').value = v || ''; });
  $('fColor').value = account ? (account.color || '#4f7cff') : '#4f7cff';
  $('fUsername').value = account ? (account.username || '') : '';
  $('fPassword').value = '';
  if (account) window.api.getCreds(account.id).then((c) => { if (editingId === account.id) $('fPassword').value = c.password || ''; });
  $('fTags').value = account ? (account.tags || []).join(', ') : '';
  $('fNote').value = account ? (account.note || '') : '';
  $('fQuota').value = account ? (account.quota || '') : '';
  $('fQuotaReset').value = account ? (account.quotaReset || '') : '';
  $('proxyResult').textContent = '';
  const fp = account && account.fingerprint;
  $('fpBox').hidden = !fp;
  $('fpRow').hidden = !fp;
  if (fp) {
    $('fpBox').textContent =
      `指纹：${fp.screen} · ${fp.cores}核/${fp.memory}GB · ${fp.timezone} · ${fp.locale} · ${fp.gpu.replace(/^ANGLE \(|,.*$/g, '')}`;
  }
  $('formError').hidden = true;
  const presetValues = [...$('fPreset').options].map((o) => o.value);
  $('fPreset').value = account && presetValues.includes(account.url) ? account.url : (account ? 'custom' : $('fPreset').value);
  setMask('modalMask', true);
  $('fName').focus();
}

function closeForm() {
  setMask('modalMask', false);
  editingId = null;
}

$('fPreset').addEventListener('change', () => {
  if ($('fPreset').value !== 'custom') $('fUrl').value = $('fPreset').value;
  else $('fUrl').focus();
});

$('testProxyBtn').addEventListener('click', async () => {
  const proxy = $('fProxy').value.trim();
  $('proxyResult').textContent = '测试中…';
  try {
    const r = await window.api.testProxy(proxy);
    $('proxyResult').textContent = `出口 IP ${r.ip} · ${r.ms}ms`;
  } catch (err) {
    $('proxyResult').textContent = `失败：${cleanErr(err)}`;
  }
});

$('accountForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = {
    name: $('fName').value.trim(),
    url: $('fUrl').value.trim(),
    proxy: $('fProxy').value.trim(),
    color: $('fColor').value,
    tags: $('fTags').value.split(/[,，]/).map((t) => t.trim()).filter(Boolean),
    note: $('fNote').value.trim(),
    quota: $('fQuota').value,
    quotaReset: $('fQuotaReset').value.trim(),
    username: $('fUsername').value.trim(),
    password: $('fPassword').value,
  };
  try {
    const data = editingId
      ? await window.api.update(editingId, input)
      : await window.api.create(input);
    applyData(data);
    closeForm();
    toast(editingId ? '已保存' : '账号已添加，在右侧登录即可');
  } catch (err) {
    const box = $('formError');
    box.textContent = cleanErr(err);
    box.hidden = false;
  }
});

$('cancelBtn').addEventListener('click', closeForm);
$('regenFpBtn').addEventListener('click', async () => {
  if (!editingId) return;
  if (!(await askConfirm('重新生成该账号指纹？相当于换一台新设备登录，页面会刷新。'))) return;
  applyData(await window.api.regenFingerprint(editingId));
  toast('指纹已重新生成');
  closeForm();
});
$('addBtn').addEventListener('click', () => openForm(null));
$('emptyAdd').addEventListener('click', () => openForm(null));
$('search').addEventListener('input', render);

// ---------- 工具栏 ----------

$('backBtn').addEventListener('click', () => window.api.nav('back'));
$('forwardBtn').addEventListener('click', () => window.api.nav('forward'));
$('reloadBtn').addEventListener('click', () => window.api.nav('reload'));
$('homeBtn').addEventListener('click', () => window.api.nav('home'));
$('externalBtn').addEventListener('click', () => window.api.nav('external'));
$('autofillBtn').addEventListener('click', () => window.api.nav('autofill'));
$('testIpBtn').addEventListener('click', async () => {
  if (!activeId) { toast('先选一个账号'); return; }
  $('testIpBtn').disabled = true;
  $('testIpBtn').textContent = '测…';
  try {
    const r = await window.api.testIp(activeId);
    toast(`出口 IP ${r.ip} · ${r.ms}ms`);
  } catch (err) {
    toast(`测 IP 失败：${cleanErr(err)}`);
  } finally {
    $('testIpBtn').disabled = false;
    $('testIpBtn').textContent = '测 IP';
  }
});

$('toggleSidebar').addEventListener('click', () => {
  const collapsed = document.body.classList.toggle('collapsed');
  window.api.setSidebarWidth(collapsed ? 0 : 292);
});

// ---------- 代理池面板 ----------

$('batchBtn').addEventListener('click', () => { setMask('batchMask', true); $('bUsers').focus(); });
$('poolBtn').addEventListener('click', () => { setMask('poolMask', true); renderPool(); $('poolText').focus(); });
$('poolClose').addEventListener('click', () => setMask('poolMask', false));

$('poolImportBtn').addEventListener('click', async () => {
  const text = $('poolText').value;
  if (!text.trim()) { toast('先粘贴代理，一行一条'); return; }
  const r = await window.api.poolImport(text);
  $('poolText').value = '';
  $('poolResult').textContent =
    `导入完成：新增 ${r.added} 条` +
    (r.duplicates ? `，重复跳过 ${r.duplicates} 条` : '') +
    (r.invalid.length ? `，无法识别 ${r.invalid.length} 行：${r.invalid.slice(0, 3).join(' / ')}` : '') +
    `。池子共 ${r.total} 条。` + (r.autoAssigned ? ` 已自动分配给 ${r.autoAssigned} 个无代理账号。` : '');
  applyData(await window.api.list());
});

$('poolTestBtn').addEventListener('click', async () => {
  if (!pool.length) { toast('池子是空的'); return; }
  $('poolTestBtn').disabled = true;
  $('poolResult').textContent = `测活中（共 ${pool.length} 条，并发 8）…`;
  try {
    const r = await window.api.poolTestAll();
    applyData(r);
    $('poolResult').textContent = `测活完成：通过 ${r.ok} 条，失败 ${r.fail} 条。分配时会优先用通过且快的。`;
  } finally { $('poolTestBtn').disabled = false; }
});

$('poolAssignBtn').addEventListener('click', async () => {
  const r = await window.api.poolAssign('empty');
  applyData(r);
  toast(r.assigned ? `已给 ${r.assigned} 个账号分配代理` : '没有需要分配的账号，或池子没空闲代理');
  if (r.stillEmpty) $('poolResult').textContent = `还有 ${r.stillEmpty} 个账号没代理，池子空闲不够，再导入一些。`;
});

$('poolReassignBtn').addEventListener('click', async () => {
  if (!(await askConfirm('全部账号重新分配代理？已登录的页面会刷新，登录态不受影响。'))) return;
  const r = await window.api.poolAssign('all');
  applyData(r);
  toast(`重新分配完成，${r.assigned} 个账号换了代理`);
});

$('poolClearBtn').addEventListener('click', async () => {
  const r = await window.api.poolClearUnused();
  applyData(r);
  toast(`已清理 ${r.removed} 条未使用代理`);
});

$('autoAssignChk').addEventListener('change', async (e) => {
  applyData(await window.api.setAutoAssign(e.target.checked));
});

$('batchCreateBtn').addEventListener('click', async () => {
  const count = Number($('bCount').value) || 1;
  const users = $('bUsers').value.split(/\r?\n/).map((x) => x.trim());
  const passes = $('bPasses').value.split(/\r?\n/).map((x) => x.trim());
  const creds = [];
  for (let i = 0; i < Math.max(users.length, passes.length); i++) {
    if (users[i] && passes[i]) creds.push({ username: users[i], password: passes[i] });
  }
  const url = $('bUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) { $('batchResult').textContent = '网址必须以 http:// 或 https:// 开头'; return; }
  try {
    const r = await window.api.createBatch({ url, count, creds });
    applyData(r);
    setMask('batchMask', false);
    toast(`已创建 ${r.created} 个账号，${r.withProxy} 个自动分配了代理${creds.length ? '，账密已存好，打开登录页自动填' : ''}`);
  } catch (err) { toast(cleanErr(err)); }
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    document.body.classList.remove('collapsed');
    window.api.setSidebarWidth(288);
    $('search').focus();
    $('search').select();
  }
});


$('densityBtn').addEventListener('click', async () => {
  const order = ['compact', 'comfort', 'roomy'];
  const next = order[(order.indexOf(density) + 1) % order.length];
  applyData(await window.api.setDensity(next));
  toast('侧边栏密度：' + { compact: '紧凑', comfort: '舒适', roomy: '宽松' }[next]);
});
$('backupBtn').addEventListener('click', async () => {
  try {
    const r = await window.api.backup();
    if (r.ok) toast(`已备份 ${r.accounts} 个账号到 ${r.dest}`);
  } catch (err) { toast('备份失败：' + cleanErr(err)); }
});
$('restoreBtn').addEventListener('click', async () => {
  try {
    const r = await window.api.restore();
    if (r && !r.ok && r.error) toast(r.error);
  } catch (err) { toast('恢复失败：' + cleanErr(err)); }
});
$('updateBtn').addEventListener('click', async () => {
  toast('正在检查更新…');
  try {
    const r = await window.api.checkUpdate();
    if (!r.ok) { toast('检查更新失败：' + r.error); return; }
    if (r.newer) {
      const yes = await askConfirm(`发现新版本 v${r.latest}（当前 v${r.current}）。\n\n点确定会自动下载、校验、替换程序文件并重启。账号数据原样保留，不用重新登录，代理也不会变。`);
      if (!yes) return;
      $('updateBtn').disabled = true;
      const u = await window.api.downloadUpdate(r);
      $('updateBtn').disabled = false;
      setMask('updateMask', false);
      if (u && !u.ok && !u.cancelled) {
        toast(u.error + ' 正在打开下载页…');
        await window.api.openRelease(r.url);
      }
    } else {
      toast(`已是最新版 v${r.current}`);
    }
  } catch (err) { toast('检查更新失败：' + cleanErr(err)); }
});

window.api.onUpdated(applyData);
window.api.onToast(toast);
window.api.list().then(applyData);

window.api.onEscape && window.api.onEscape(() => {
  document.body.classList.remove('collapsed');
  window.api.setSidebarWidth(288);
  ['modalMask', 'poolMask', 'confirmMask', 'updateMask', 'settingsMask', 'batchMask'].forEach((m) => { $(m).hidden = true; });
  window.api.setModalOpen(false);
});

window.api.onUpdateProgress && window.api.onUpdateProgress(({ phase, percent }) => {
  if (percent < 0 || !phase) { setMask('updateMask', false); return; }
  setMask('updateMask', true);
  $('updatePhase').textContent = phase + '，请勿关闭软件';
  $('updateBar').style.width = Math.max(0, Math.min(100, percent)) + '%';
  $('updatePct').textContent = percent + '%';
});

function renderProxySummary() {
  const box = $('proxySummary');
  box.innerHTML = '';
  const rows = [...(pool || [])].sort((a, b) => (b.useCount || 0) - (a.useCount || 0));
  if (!rows.length) { box.innerHTML = '<p class="muted">代理池是空的</p>'; return; }
  for (const item of rows) {
    const row = document.createElement('div');
    row.className = 'summary-row';
    const name = document.createElement('span');
    name.textContent = item.masked + (item.usedBy ? `（${item.usedBy} 在用）` : '');
    const cnt = document.createElement('b');
    cnt.textContent = `${item.useCount || 0} 次`;
    row.append(name, cnt);
    box.appendChild(row);
  }
}
$('settingsBtn').addEventListener('click', () => { renderProxySummary(); setMask('settingsMask', true); });
$('settingsClose').addEventListener('click', () => setMask('settingsMask', false));

$('batchClose').addEventListener('click', () => setMask('batchMask', false));
$('bPreset').addEventListener('change', () => {
  if ($('bPreset').value !== 'custom') $('bUrl').value = $('bPreset').value;
  else $('bUrl').focus();
});

$('fingerprintChk').addEventListener('change', async (e) => {
  applyData(await window.api.setFingerprint(e.target.checked));
  toast(e.target.checked ? '指纹伪装已开，页面已刷新' : '指纹伪装已关，页面已刷新，去过验证吧');
});
