'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildProfile, buildFingerprintScript, localeForCountry, acceptLanguage } = require('../src/fingerprint');

test('同一账号指纹稳定，不同账号不同', () => {
  const a1 = buildProfile('account-aaa');
  const a2 = buildProfile('account-aaa');
  const b = buildProfile('account-bbb');
  assert.deepEqual(a1, a2);
  assert.notEqual(a1.noiseSeed, b.noiseSeed);
});

test('时区语言跟随代理地理', () => {
  const p = buildProfile('x', { timezone: 'Asia/Tokyo', locale: 'ja-JP' });
  assert.equal(p.timezone, 'Asia/Tokyo');
  assert.equal(p.locale, 'ja-JP');
  assert.equal(localeForCountry('JP'), 'ja-JP');
  assert.equal(localeForCountry('ZZ'), 'en-US');
  assert.equal(acceptLanguage('ja-JP'), 'ja-JP,ja;q=0.9,en;q=0.8');
});

test('注入脚本包含账号参数且语法可解析', () => {
  const script = buildFingerprintScript(buildProfile('seed-1'));
  assert.ok(script.includes('hardwareConcurrency'));
  assert.ok(script.includes('37446'));
  new Function(script); // 只解析不执行
});
