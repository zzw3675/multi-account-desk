'use strict';

// 每账号独立指纹：由账号种子确定性生成，同一账号每次打开都一致，
// 不同账号互不相同。参数都取真实 Windows 机器的常见组合，避免
// “随机拼凑出不存在的设备”反而被风控盯上。

const SCREENS = [
  [1920, 1080], [1920, 1080], [1920, 1080], [1536, 864], [1366, 768],
  [2560, 1440], [1600, 900], [1440, 900], [1280, 720], [1680, 1050],
];
const DPRS = [1, 1, 1, 1.25, 1.5];
const CORES = [4, 6, 8, 8, 12, 16];
const MEMORIES = [4, 8, 8, 16];
const GPUS = [
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (Intel)', 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (NVIDIA)', 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)'],
  ['Google Inc. (AMD)', 'ANGLE (AMD, AMD Radeon RX 6600 Direct3D11 vs_5_0 ps_5_0, D3D11)'],
];
const SAMPLE_RATES = [44100, 48000, 48000];

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seedStr) {
  let state = hashSeed(seedStr) || 1;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return ((state >>> 0) / 4294967296);
  };
}

function pick(rand, arr) {
  return arr[Math.floor(rand() * arr.length)];
}

// geo: { timezone, locale } 来自代理出口 IP 地理位置；没有时用美区默认
function buildProfile(seed, geo) {
  const rand = rng(String(seed));
  const [width, height] = pick(rand, SCREENS);
  const [gpuVendor, gpuRenderer] = pick(rand, GPUS);
  return {
    seed: String(seed),
    noiseSeed: hashSeed(String(seed)) % 100000,
    screen: { width, height, availWidth: width, availHeight: height - 40, colorDepth: 24 },
    devicePixelRatio: pick(rand, DPRS),
    hardwareConcurrency: pick(rand, CORES),
    deviceMemory: pick(rand, MEMORIES),
    gpuVendor,
    gpuRenderer,
    sampleRate: pick(rand, SAMPLE_RATES),
    timezone: (geo && geo.timezone) || 'America/New_York',
    locale: (geo && geo.locale) || 'en-US',
    platform: 'Win32',
  };
}

const COUNTRY_LOCALES = {
  US: 'en-US', GB: 'en-GB', CA: 'en-CA', AU: 'en-AU', SG: 'en-SG',
  JP: 'ja-JP', KR: 'ko-KR', HK: 'zh-HK', TW: 'zh-TW', CN: 'zh-CN',
  DE: 'de-DE', FR: 'fr-FR', NL: 'nl-NL', ES: 'es-ES', IT: 'it-IT',
  BR: 'pt-BR', IN: 'en-IN', ID: 'id-ID', TH: 'th-TH', VN: 'vi-VN',
  PH: 'en-PH', MY: 'en-MY', TR: 'tr-TR', PL: 'pl-PL', SE: 'sv-SE',
};

function localeForCountry(code) {
  return COUNTRY_LOCALES[String(code || '').toUpperCase()] || 'en-US';
}

function acceptLanguage(locale) {
  const base = locale.split('-')[0];
  return base === locale ? locale : `${locale},${base};q=0.9,en;q=0.8`;
}

// 注入到每个页面主世界、页面脚本运行之前执行的指纹脚本。
// 原则：加微小确定性噪点而不是阻断 API——阻断本身就是最醒目的作弊特征。
function buildFingerprintScript(profile) {
  const cfg = JSON.stringify(profile);
  return `(() => {
  const P = ${cfg};
  const def = (obj, prop, value) => {
    try { Object.defineProperty(obj, prop, { get: () => value, configurable: true }); } catch (e) {}
  };
  // 基础硬件与语言
  def(Navigator.prototype, 'hardwareConcurrency', P.hardwareConcurrency);
  def(Navigator.prototype, 'deviceMemory', P.deviceMemory);
  def(Navigator.prototype, 'platform', P.platform);
  def(Navigator.prototype, 'language', P.locale);
  def(Navigator.prototype, 'languages', [P.locale, P.locale.split('-')[0], 'en']);
  def(Navigator.prototype, 'webdriver', false);
  // 屏幕
  def(Screen.prototype, 'width', P.screen.width);
  def(Screen.prototype, 'height', P.screen.height);
  def(Screen.prototype, 'availWidth', P.screen.availWidth);
  def(Screen.prototype, 'availHeight', P.screen.availHeight);
  def(Screen.prototype, 'colorDepth', P.screen.colorDepth);
  def(Screen.prototype, 'pixelDepth', P.screen.colorDepth);
  def(window, 'devicePixelRatio', P.devicePixelRatio);
  // 时区（CDP 覆盖为主，这里兜底 Intl）
  try {
    const origResolved = Intl.DateTimeFormat.prototype.resolvedOptions;
    Intl.DateTimeFormat.prototype.resolvedOptions = function () {
      const r = origResolved.call(this);
      r.timeZone = P.timezone;
      r.locale = P.locale;
      return r;
    };
  } catch (e) {}
  // Canvas 确定性微噪点：同一账号每次读数一致，不同账号哈希不同
  const noise = (i) => {
    let x = (P.noiseSeed + i * 2654435761) >>> 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    return (x >>> 0) % 3 - 1;
  };
  try {
    const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      const data = origGetImageData.apply(this, args);
      const d = data.data;
      const step = d.length <= 2000000 ? 4 : 4096;
      for (let i = 0; i < d.length; i += step) {
        if (d[i + 3] > 0) d[i] = Math.max(0, Math.min(255, d[i] + noise(i)));
      }
      return data;
    };
    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      try {
        if (this.width > 0 && this.height > 0 && this.width * this.height <= 4000000) {
          const clone = document.createElement('canvas');
          clone.width = this.width; clone.height = this.height;
          const cctx = clone.getContext('2d');
          cctx.drawImage(this, 0, 0);
          const img = origGetImageData.call(cctx, 0, 0, clone.width, clone.height);
          const d = img.data;
          const step = d.length <= 2000000 ? 4 : 4096;
          for (let i = 0; i < d.length; i += step) {
            if (d[i + 3] > 0) d[i] = Math.max(0, Math.min(255, d[i] + noise(i)));
          }
          cctx.putImageData(img, 0, 0);
          return origToDataURL.apply(clone, args);
        }
      } catch (e) {}
      return origToDataURL.apply(this, args);
    };
  } catch (e) {}
  // WebGL 显卡型号
  try {
    const patchGL = (proto) => {
      if (!proto) return;
      const orig = proto.getParameter;
      proto.getParameter = function (p) {
        if (p === 37445) return P.gpuVendor;   // UNMASKED_VENDOR_WEBGL
        if (p === 37446) return P.gpuRenderer; // UNMASKED_RENDERER_WEBGL
        return orig.call(this, p);
      };
    };
    patchGL(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
    patchGL(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);
  } catch (e) {}
  // AudioContext 采样率与微噪点
  try {
    if (window.AudioContext) def(AudioContext.prototype, 'sampleRate', P.sampleRate);
    if (window.OfflineAudioContext) def(OfflineAudioContext.prototype, 'sampleRate', P.sampleRate);
    const origGetChannelData = AudioBuffer.prototype.getChannelData;
    AudioBuffer.prototype.getChannelData = function (ch) {
      const data = origGetChannelData.call(this, ch);
      for (let i = 0; i < data.length; i += 4096) {
        data[i] = data[i] + noise(i) * 1e-7;
      }
      return data;
    };
  } catch (e) {}
  // 让被改过的函数 toString 看起来像原生实现，降低注入痕迹
  try {
    const nativeToString = Function.prototype.toString;
    const patched = new Map();
    const mark = (fn, name) => { if (fn) patched.set(fn, 'function ' + name + '() { [native code] }'); };
    mark(CanvasRenderingContext2D.prototype.getImageData, 'getImageData');
    mark(HTMLCanvasElement.prototype.toDataURL, 'toDataURL');
    if (window.WebGLRenderingContext) mark(WebGLRenderingContext.prototype.getParameter, 'getParameter');
    if (window.WebGL2RenderingContext) mark(WebGL2RenderingContext.prototype.getParameter, 'getParameter');
    mark(AudioBuffer.prototype.getChannelData, 'getChannelData');
    mark(Intl.DateTimeFormat.prototype.resolvedOptions, 'resolvedOptions');
    Function.prototype.toString = function () {
      if (patched.has(this)) return patched.get(this);
      return nativeToString.call(this);
    };
    patched.set(Function.prototype.toString, 'function toString() { [native code] }');
  } catch (e) {}
})();`;
}

module.exports = { buildProfile, buildFingerprintScript, localeForCountry, acceptLanguage, hashSeed };
