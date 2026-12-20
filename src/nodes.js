'use strict';

// 节点链接解析 -> sing-box outbound。
// 支持 hy2/hysteria2、vless、trojan、ss、tuic、vmess。
// 这些协议浏览器内核不认，由内置 sing-box 转成本地 socks5 再喂给账号 session。

const NODE_SCHEMES = new Set(['hy2', 'hysteria2', 'vless', 'trojan', 'ss', 'tuic', 'vmess']);

function isNodeLink(input) {
  const m = String(input || '').trim().match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
  return !!m && NODE_SCHEMES.has(m[1].toLowerCase());
}

function b64decode(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64').toString('utf8');
}

function tlsOf(q, fallbackSni) {
  const security = (q.get('security') || '').toLowerCase();
  const sni = q.get('sni') || q.get('peer') || fallbackSni || '';
  const insecure = ['1', 'true'].includes((q.get('insecure') || q.get('allowInsecure') || '').toLowerCase());
  const tls = { enabled: true, server_name: sni, insecure };
  const fp = q.get('fp');
  if (fp) tls.utls = { enabled: true, fingerprint: fp };
  const alpn = q.get('alpn');
  if (alpn) tls.alpn = alpn.split(',');
  if (security === 'reality') {
    tls.reality = { enabled: true, public_key: q.get('pbk') || '', short_id: q.get('sid') || '' };
  }
  return tls;
}

function transportOf(q) {
  const type = (q.get('type') || 'tcp').toLowerCase();
  if (type === 'ws') {
    const t = { type: 'ws', path: q.get('path') || '/' };
    const host = q.get('host');
    if (host) t.headers = { Host: host };
    return t;
  }
  if (type === 'grpc') return { type: 'grpc', service_name: q.get('serviceName') || '' };
  if (type === 'http' || type === 'h2') {
    const t = { type: 'http', path: q.get('path') || '/' };
    const host = q.get('host');
    if (host) t.host = host.split(',');
    return t;
  }
  if (type === 'httpupgrade') {
    const t = { type: 'httpupgrade', path: q.get('path') || '/' };
    const host = q.get('host');
    if (host) t.host = host;
    return t;
  }
  return null;
}

function parseNode(link, tag) {
  const raw = String(link || '').trim();
  const scheme = raw.slice(0, raw.indexOf('://')).toLowerCase();

  if (scheme === 'vmess') {
    const j = JSON.parse(b64decode(raw.slice('vmess://'.length).split('#')[0]));
    const out = {
      type: 'vmess', tag, server: j.add, server_port: Number(j.port),
      uuid: j.id, security: j.scy || 'auto', alter_id: Number(j.aid) || 0,
    };
    if (j.tls === 'tls') out.tls = { enabled: true, server_name: j.sni || j.host || j.add, insecure: false };
    const q = new URLSearchParams({ type: j.net || 'tcp', path: j.path || '/', host: j.host || '', serviceName: j.path || '' });
    const tr = transportOf(q);
    if (tr) out.transport = tr;
    return out;
  }

  // hy2 端口跳跃写成 host:20000-50000，URL 解析不了，先摘出来
  let portRange = '';
  const rangeMatch = raw.match(/@([^/@:?#]+):(\d+-\d+)(?=[/?#]|$)/);
  const cleaned = rangeMatch ? raw.replace(`:${rangeMatch[2]}`, '') : raw;
  if (rangeMatch) portRange = rangeMatch[2];
  const url = new URL(cleaned);
  const q = url.searchParams;
  const host = url.hostname;
  const port = Number(url.port);
  const user = decodeURIComponent(url.username || '');
  const pass = decodeURIComponent(url.password || '');

  if (scheme === 'hy2' || scheme === 'hysteria2') {
    const out = {
      type: 'hysteria2', tag, server: host,
      password: user || pass,
      tls: tlsOf(q, host),
    };
    const mport = q.get('mport') || portRange;
    if (mport) out.server_ports = mport.split(',').map((r) => r.replace('-', ':'));
    else if (port) out.server_port = port;
    else throw new Error('hy2 节点缺少端口');
    const obfs = q.get('obfs');
    if (obfs) out.obfs = { type: obfs, password: q.get('obfs-password') || '' };
    const up = q.get('upmbps'); const down = q.get('downmbps');
    if (up) out.up_mbps = Number(up);
    if (down) out.down_mbps = Number(down);
    return out;
  }

  if (scheme === 'vless') {
    const out = { type: 'vless', tag, server: host, server_port: port, uuid: user };
    const flow = q.get('flow');
    if (flow) out.flow = flow;
    const security = (q.get('security') || '').toLowerCase();
    if (security === 'tls' || security === 'reality') out.tls = tlsOf(q, host);
    const tr = transportOf(q);
    if (tr) out.transport = tr;
    return out;
  }

  if (scheme === 'trojan') {
    const out = { type: 'trojan', tag, server: host, server_port: port, password: user || pass, tls: tlsOf(q, host) };
    const tr = transportOf(q);
    if (tr) out.transport = tr;
    return out;
  }

  if (scheme === 'tuic') {
    return {
      type: 'tuic', tag, server: host, server_port: port,
      uuid: user, password: pass,
      congestion_control: q.get('congestion_control') || 'bbr',
      tls: tlsOf(q, host),
    };
  }

  if (scheme === 'ss') {
    let method = user; let password = pass;
    if (!pass) {
      const decoded = b64decode(user);
      const idx = decoded.indexOf(':');
      method = decoded.slice(0, idx); password = decoded.slice(idx + 1);
    }
    return { type: 'shadowsocks', tag, server: host, server_port: port, method, password };
  }

  throw new Error(`不支持的节点协议：${scheme}`);
}

function nodeName(link) {
  try {
    const hash = String(link).split('#')[1];
    if (hash) return decodeURIComponent(hash);
  } catch { /* ignore */ }
  return '';
}

function maskNode(link) {
  const scheme = String(link).slice(0, String(link).indexOf('://')).toLowerCase();
  const name = nodeName(link);
  try {
    const url = new URL(link);
    return `${scheme}://${url.hostname}${url.port ? ':' + url.port : ''}${name ? ' #' + name : ''}`;
  } catch {
    return `${scheme}://节点${name ? ' #' + name : ''}`;
  }
}

module.exports = { isNodeLink, parseNode, maskNode, nodeName };
