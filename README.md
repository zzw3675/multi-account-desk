# Multi-Account Desk

左侧栏一列账号一键切，每个账号**独立登录态 + 独立代理出口**。不破解任何平台协议：每个账号就是一个隔离的网页容器，你自己登进去手动用。

## 功能

- **账号隔离**：每个账号一个独立 session 分区（Cookie / localStorage / 缓存互不串），登录一次长期保留，重启不丢。
- **独立代理**：每个账号可绑自己的 `http://` / `https://` / `socks5://` / `socks4://` 代理（支持账密），留空即直连。改代理后自动重连刷新。
- **代理池 + 自动分配**：左侧栏「代理池」里粘一堆代理（一行一条，兼容 `host:port:user:pass`、`user:pass@host:port`、`socks5://…` 等格式），自动去重；可全部测活（并发 8，显示出口 IP 与延迟），分配时优先用测活通过且快的。新建账号自动从池子领一条，批量建号一人一条不重复，账号行「换IP」一键换空闲代理，删号自动释放回池。
- **批量建号**：代理池面板底部选平台和个数，一次建好并自动命名（Muse 1号、2号…）、自动分配代理，逐个点进去登录即可。
- **测出口 IP**：保存前可先测一条代理；使用中点工具栏「测 IP」看当前账号真实出口，侧边栏同步显示。
- **切号**：点击侧边栏，或 `Ctrl/Cmd + 1~9`、`Ctrl+Tab` 轮换；后台页面保活上限 6 个，超了回收最久没用的省内存（登录态不受影响）。拖拽排序，搜索过滤。记住窗口大小位置，单实例运行。
- **登录弹窗**：OAuth 弹窗用同一账号 session 打开，登录态共享。
- **每账号独立指纹**：种子确定性生成，同一账号每次打开一致、不同账号互不相同。覆盖 Canvas 微噪点、WebGL 显卡型号、AudioContext 采样率与噪点、屏幕分辨率/DPR、CPU 核数/内存、语言与 Accept-Language、UA Client Hints；时区与语言自动跟随代理出口 IP 的地理位置（查到后自动应用）。WebRTC 强制只走代理，杜绝真实 IP 穿透。编辑账号里可看指纹摘要、可一键重新生成。注意：这是 CDP+注入层实现，不等于 AdsPower 那种改 Chromium 内核；字体列表、TLS 指纹、IP 本身质量（住宅 vs 机房）和使用行为仍是风控信号，工具只能把关联面压到最小，不能保证不封。
- **安全默认**：代理账密用系统钥匙串加密落盘（macOS Keychain / Windows DPAPI）；摄像头、麦克风、定位等权限默认拒绝；删除账号时清掉其全部登录态与缓存；无自动审批、无电脑操控、无云同步，数据全在本机。

## 绿色版（Windows）

解压 `MultiAccountDesk-portable.zip`，双击里面的 `MultiAccountDesk.exe` 就能用，不用安装。账号与登录态存在 exe 旁边的 `data/` 目录，整个文件夹拷走即迁移（代理账密经 Windows DPAPI 加密，换电脑/换 Windows 用户后需重新填代理）。首次运行 SmartScreen 拦截时点「更多信息 → 仍要运行」。

## 运行

需要 Node.js 18+。

```bash
npm install
npm start
```

## 打包安装包

```bash
npm run dist:win   # Windows .exe 安装包（在 Windows 上打，或用 CI）
npm run dist:mac   # macOS .dmg（在 macOS 上打）
npm run dist       # 当前系统
```

未做代码签名：Windows 首次运行点「更多信息 → 仍要运行」；macOS 右键打开，或执行 `xattr -rd com.apple.quarantine /Applications/MultiAccountDesk.app`。

## 用法

1. 点「+ 新增」：起名、选平台（或自定义网址）、填该账号的代理，先点「测这条代理」确认出口 IP 是对的，再保存。
2. 在右侧页面里正常登录这个账号。之后切号不用再登。
3. 每个账号重复一遍，绑不同的代理，就是不同的出口 IP。

代理格式示例：

```
http://127.0.0.1:7890
http://user:pass@1.2.3.4:8080
socks5://user:pass@proxy.example.com:1080
```

配合 Clash Verge 多端口、机场订阅转出的本地端口、住宅代理等都能用——只要最终给到一条 http/socks5 地址。

## 说明与限制

- 某些平台的 Google 登录可能拦截内嵌浏览器（「此浏览器不安全」）。已做 UA 清理降低概率；若仍被拦，该账号可先用系统浏览器登录后……（本版未做 Cookie 导入，需要的话再加）。
- 数据目录：Electron 的 userData（macOS `~/Library/Application Support/Multi-Account Desk/`，Windows `%APPDATA%\Multi-Account Desk\`）。备份或迁移拷整个目录即可。
- 无钥匙串的 Linux 环境下代理账密会以 base64 落盘（非加密），介意就别在那种环境存带账密的代理。

## 测试

```bash
npm test     # 代理解析单元测试
npm run check  # 语法检查
```
