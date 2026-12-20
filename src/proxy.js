'use strict';

// 代理字符串解析与 Electron proxyRules 生成。
// 支持格式：
//   http://host:port
//   http://user:pass@host:port
//   https://user:pass@host:port
//   socks5://user:pass@host:port
//   socks4://host:port
//   host:port            （默认按 http）

const SUPPORTED = new Set(['http', 'https', 'socks5', 'socks4']);
const { isNodeLink, parseNode, maskNode } = require('./nodes');

function parseProxy(input) {
  if (input == null) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) ? raw : `http://${raw}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`代理地址无法解析：${raw}`);
  }

  const scheme = url.protocol.replace(':', '').toLowerCase();
  if (!SUPPORTED.has(scheme)) {
    throw new Error(`不支持的代理协议：${scheme}（只支持 http / https / socks5 / socks4）`);
  }
  if (!url.hostname) throw new Error('代理地址缺少主机名');
  const port = Number(url.port);
  if (!port || port < 1 || port > 65535) throw new Error('代理地址缺少有效端口');

  return {
    scheme,
    host: url.hostname,
    port,
    username: url.username ? decodeURIComponent(url.username) : '',
    password: url.password ? decodeURIComponent(url.password) : '',
  };
}

// 生成 Electron session.setProxy 用的 proxyRules。
// http/https 代理同时接管 http 与 https 流量；socks 代理走 socks= 规则。
function toProxyRules(parsed) {
  if (!parsed) return '';
  const endpoint = `${parsed.host}:${parsed.port}`;
  if (parsed.scheme === 'socks5' || parsed.scheme === 'socks4') {
    return `socks=${endpoint}`;
  }
  return `http=${endpoint};https=${endpoint}`;
}

// 展示用：隐藏密码
function maskProxy(input) {
  if (isNodeLink(input)) return maskNode(input);
  const p = parseProxy(input);
  if (!p) return '';
  const auth = p.username ? `${p.username}${p.password ? ':•••' : ''}@` : '';
  return `${p.scheme}://${auth}${p.host}:${p.port}`;
}

// 规范化成 scheme://user:pass@host:port（账密做 URL 编码）
function normalizeProxy(input) {
  if (isNodeLink(input)) { parseNode(String(input).trim(), 'check'); return String(input).trim(); }
  const p = parseProxy(input);
  if (!p) return '';
  const auth = p.username
    ? `${encodeURIComponent(p.username)}${p.password ? ':' + encodeURIComponent(p.password) : ''}@`
    : '';
  return `${p.scheme}://${auth}${p.host}:${p.port}`;
}

// 解析批量粘贴的一行代理，兼容市面常见格式：
//   http://user:pass@host:port   socks5://host:port
//   host:port                    user:pass@host:port
//   host:port:user:pass          （住宅代理最常见）
//   socks5 host:port:user:pass   socks5:host:port:user:pass
function parseProxyLine(line) {
  let raw = String(line || '').trim().replace(/^["']|["',;]$/g, '').trim();
  if (!raw || raw.startsWith('#') || raw.startsWith('//')) return null;

  let scheme = 'http';
  const schemePrefix = raw.match(/^(socks5|socks4|https?)[\s:]+(?![/])/i);
  if (schemePrefix && !raw.includes('://')) {
    scheme = schemePrefix[1].toLowerCase();
    raw = raw.slice(schemePrefix[0].length).trim();
  }

  if (isNodeLink(raw)) return normalizeProxy(raw);
  if (raw.includes('://')) return normalizeProxy(raw);
  if (raw.includes('@')) return normalizeProxy(`${scheme}://${raw}`);

  const parts = raw.split(':');
  if (parts.length === 2) return normalizeProxy(`${scheme}://${raw}`);
  if (parts.length >= 4) {
    const [host, port, user, ...rest] = parts;
    const pass = rest.join(':');
    return normalizeProxy(
      `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`
    );
  }
  throw new Error(`无法识别的代理格式：${line}`);
}

// 解析一整段粘贴文本，返回 { proxies: [规范化后去重], invalid: [坏行] }
function parseProxyList(text) {
  const proxies = [];
  const seen = new Set();
  const invalid = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const p = parseProxyLine(line);
      if (!p) continue;
      if (!seen.has(p)) { seen.add(p); proxies.push(p); }
    } catch {
      invalid.push(line.trim());
    }
  }
  return { proxies, invalid };
}

module.exports = { parseProxy, toProxyRules, maskProxy, normalizeProxy, parseProxyLine, parseProxyList };
