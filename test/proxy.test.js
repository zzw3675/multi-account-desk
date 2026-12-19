'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseProxy, toProxyRules, maskProxy, parseProxyLine, parseProxyList } = require('../src/proxy');

test('解析带账密的 http 代理', () => {
  const p = parseProxy('http://user:p%40ss@1.2.3.4:8080');
  assert.deepEqual(p, { scheme: 'http', host: '1.2.3.4', port: 8080, username: 'user', password: 'p@ss' });
  assert.equal(toProxyRules(p), 'http=1.2.3.4:8080;https=1.2.3.4:8080');
});

test('解析 socks5 代理', () => {
  const p = parseProxy('socks5://u:p@proxy.example.com:1080');
  assert.equal(p.scheme, 'socks5');
  assert.equal(toProxyRules(p), 'socks=proxy.example.com:1080');
});

test('无协议默认 http', () => {
  const p = parseProxy('127.0.0.1:7890');
  assert.equal(p.scheme, 'http');
  assert.equal(p.port, 7890);
});

test('空代理返回 null', () => {
  assert.equal(parseProxy(''), null);
  assert.equal(parseProxy(null), null);
  assert.equal(toProxyRules(null), '');
});

test('非法代理抛错', () => {
  assert.throws(() => parseProxy('ftp://host:21'), /不支持的代理协议/);
  assert.throws(() => parseProxy('http://host'), /缺少有效端口/);
});

test('maskProxy 隐藏密码', () => {
  assert.equal(maskProxy('http://user:secret@1.2.3.4:8080'), 'http://user:•••@1.2.3.4:8080');
});


test('批量格式 host:port:user:pass', () => {
  assert.equal(parseProxyLine('1.2.3.4:8080:alice:secret'), 'http://alice:secret@1.2.3.4:8080');
});

test('批量格式 user:pass@host:port 与 socks5 前缀', () => {
  assert.equal(parseProxyLine('alice:secret@1.2.3.4:8080'), 'http://alice:secret@1.2.3.4:8080');
  assert.equal(parseProxyLine('socks5 1.2.3.4:1080:alice:secret'), 'socks5://alice:secret@1.2.3.4:1080');
  assert.equal(parseProxyLine('socks5://1.2.3.4:1080'), 'socks5://1.2.3.4:1080');
});

test('parseProxyList 去重并报告坏行', () => {
  const r = parseProxyList([
    '1.2.3.4:8080:alice:secret',
    'http://alice:secret@1.2.3.4:8080',
    '这不是代理',
    '',
    '# 注释行',
    '5.6.7.8:3128',
  ].join('\n'));
  assert.deepEqual(r.proxies, ['http://alice:secret@1.2.3.4:8080', 'http://5.6.7.8:3128']);
  assert.deepEqual(r.invalid, ['这不是代理']);
});
