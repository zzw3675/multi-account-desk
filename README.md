<div align="center">

# 🖥️ Multi-Account Desk

### 一个桌面，装下所有账号

**每账号独立登录态 · 独立代理出口 · 独立设备指纹**
侧边栏一键切换，互不串号，互不关联。

[![Release](https://img.shields.io/github/v/release/zzw3675/multi-account-desk?style=for-the-badge&color=8b7cf6)](https://github.com/zzw3675/multi-account-desk/releases)
[![Downloads](https://img.shields.io/github/downloads/zzw3675/multi-account-desk/total?style=for-the-badge&color=e879c6)](https://github.com/zzw3675/multi-account-desk/releases)
[![Platform](https://img.shields.io/badge/Windows-绿色版免安装-3ecf9a?style=for-the-badge)](#-下载)

[⬇️ 下载最新版](https://github.com/zzw3675/multi-account-desk/releases/latest) · [✨ 功能](#-为什么用它) · [🚀 三步上手](#-三步上手) · [🛡️ 安全与防关联](#️-安全与防关联)

![Multi-Account Desk 主界面](docs/images/main.png)

</div>

---

## 😖 你是不是也这样？

手里一堆 AI 账号，Muse、ChatGPT、Claude、Gemini……

- 开一排浏览器窗口，**登一个掉一个**，Cookie 互相打架；
- 每个号想走不同代理，**切来切去全靠手**，一不小心就串 IP；
- 平台一看：同一台设备、同一个出口、同一套指纹——**关联封号，一封一串**。

**Multi-Account Desk 就是为这件事做的。** 它不破解任何平台协议，不搞黑科技，就是把每个账号关进自己的小房间：自己的登录态、自己的代理出口、自己的设备指纹。你手动登录、手动使用，它负责隔离和切换。

## ✨ 为什么用它

| | 功能 | 说明 |
|---|---|---|
| 🔐 | **登录态隔离** | 每账号独立 session 分区，Cookie / localStorage / 缓存互不串，登一次长期保留 |
| 🌍 | **一号一 IP** | 每账号绑自己的 http/https/socks5/socks4 代理（支持账密），分配好就固定，**启动绝不自动改动** |
| 🎲 | **代理池自动分配** | 一堆代理粘进来，自动去重、测活、按速度分配；批量建号一人一条 |
| 🧬 | **独立设备指纹** | Canvas、WebGL 显卡、Audio、屏幕、CPU/内存、语言、时区各不相同，同账号稳定不变 |
| 🕵️ | **防 IP 穿透** | WebRTC 强制走代理，真实 IP 不泄漏；时区语言自动跟随代理出口地理 |
| 💾 | **备份 / 恢复** | 一键备份全部账号数据，换电脑、重装系统一键恢复 |
| 🔄 | **自动更新** | 软件内检查更新，一键下载校验替换重启，账号数据原样保留 |
| 🏷️ | **标签 + 备注** | 给号打标签（抖音/养号/主力…），点标签一键筛选；手工备注额度状态、刷新时间、这个号在做什么，侧边栏直接看 |
| 🎨 | **柔软好用** | 圆角、渐变、毛玻璃，侧边栏密度三档可调，`Ctrl+1~9` 切号，拖拽排序，搜索直达 |

预设 **Hark Pro · Muse · ChatGPT · Claude · Gemini · Cue · 豆包 · Grok**，也能自定义任意网址——不止 AI，任何需要多账号隔离的网站都能装。

![代理池](docs/images/pool.png)

<div align="center"><i>代理池：粘进来自动测活、自动分配，谁绑了哪条一目了然</i></div>

## ⬇️ 下载

Windows 绿色版，**免安装**，解压双击就能用：

- **[MultiAccountDesk-portable.7z](https://github.com/zzw3675/multi-account-desk/releases/latest)**（约 78MB，体积小，需 7-Zip / WinRAR 解压）
- **[MultiAccountDesk-portable.zip](https://github.com/zzw3675/multi-account-desk/releases/latest)**（约 110MB，Windows 自带解压）

> 首次运行 Windows SmartScreen 可能拦截（未做代码签名），点「更多信息 → 仍要运行」即可。
> 账号数据存在 exe 旁边的 `data/` 文件夹，整个文件夹拷走即迁移；更新时保留 `data/`，不用重新登录。

## 🚀 三步上手

1. **粘代理**：打开「代理池」，把一堆代理粘进去（一行一条，`host:port:user:pass`、`socks5://…` 等格式都认），点「全部测活」。
2. **建账号**：「批量创建」选平台和个数，自动命名、自动一人一条代理。
3. **逐个登录**：点侧边栏账号，在右侧登录一次。之后 `Ctrl+1~9` 随便切，登录态长期保留。

就这么简单。代理分配好之后**不会自己变**——不手动点「换IP」或「重新分配」，每个号的出口 IP 一直固定。

## 🛡️ 安全与防关联

- 🔑 代理账密用系统钥匙串加密落盘（Windows DPAPI / macOS Keychain），界面只显示打码
- 📷 摄像头 / 麦克风 / 定位默认拒绝；无自动审批、无电脑操控、无云同步，**数据全在本机**
- 🧬 指纹由账号种子确定性生成：同一账号每次打开都是同一台「设备」，不同账号互不相同；Canvas 加微噪点而不是阻断 API（阻断本身最可疑）
- 🌐 时区与语言自动跟随代理出口 IP 的地理位置，IP 在纽约，时区就是纽约
- ⬇️ 下载文件弹保存对话框确认，不自动落盘；外部协议只放行 mailto/tel

> 说句实话：指纹是注入层实现，不等于改 Chromium 内核的商业防关联浏览器；字体列表、TLS 指纹、代理 IP 本身的质量（住宅 vs 机房）和你的使用行为，仍是风控信号。这个工具把关联面压到最小，但不能保证不封——谁保证谁是骗子。

## ❓ 常见问题

**更新会丢账号吗？**
不会。程序和数据分离，更新只换程序文件，`data/` 原样保留，不用重新登录，代理和指纹都不变。软件内「检查更新」可一键自动更新。

**换电脑怎么办？**
点「备份」导出数据文件夹，新电脑装好软件点「恢复」选它即可。注意代理账密经本机 DPAPI 加密，换电脑后需重新填一遍代理，登录态不受影响。

**代理会自动换吗？**
不会。自动分配只发生在建号、导入代理、你手动点按钮的时候。平时启动、切换账号，代理纹丝不动，IP 保持不变。

**能用哪些平台？**
预设 Hark Pro、Muse、ChatGPT、Claude、Gemini、Cue、豆包、Grok，也可自定义任意网址。

## 🛠️ 从源码运行

```bash
npm install
npm start          # 开发运行
npm test           # 单元测试
npm run dist:win   # 打包 Windows 绿色版
```

技术栈：Electron（Chromium 内核）· 每账号独立 session 分区 · CDP 指纹注入

## 📄 说明

本项目是本地多账号隔离工具，不破解任何平台的私有协议，不提供账号、不提供代理。账号与代理请自备，使用请遵守各平台服务条款。

<div align="center">

**[⬇️ 现在下载 Multi-Account Desk](https://github.com/zzw3675/multi-account-desk/releases/latest)**

一个桌面，装下所有账号。🖥️✨

</div>
