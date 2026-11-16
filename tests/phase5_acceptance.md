# Phase 5 验收记录（2026-11-16）

> 目标：浏览器自动化（OpenClaw 原生 Browser 工具）。
> 验收标准：托管浏览器 CLI 链路 + Agent 端到端真实调用。

## 1. CLI 链路实测（真实输出）

```
$ openclaw browser --browser-profile openclaw doctor
OK gateway: browser control endpoint reachable
OK plugin: enabled
OK profile: openclaw (cdp)
FAIL browser: not running; run `openclaw browser start`   → start 后恢复

$ openclaw browser --browser-profile openclaw start
🦞 browser [openclaw] running: true

$ openclaw browser --browser-profile openclaw open https://example.com
opened: https://example.com/
tab: t1
id: 9A9A522248BF0A32C7D09576EFF9AE04

$ openclaw browser --browser-profile openclaw snapshot --format ai
- generic [active] [ref=e1]:
  - paragraph [ref=e7]: 该域名仅用于文档示例，无需获得许可。…
  - link "Learn more" [ref=e13] → https://iana.org/help/example-domains
```

## 2. Agent 端到端实测（HTTP API，deepseek-v4-flash）

请求：「请用浏览器工具打开 https://example.com（若已打开就直接查看当前标签页），然后告诉我页面标题和主要内容大意。」

回复（节选）：

```
页面标题：Example Domain
主要内容：…保留域名页面…多语言重复说明…底部有 "Learn more" 链接。
```

usage: prompt_tokens=67246（cached 63872）, completion_tokens=901

## 3. 关键问题与修复

**本机代理 fake-ip 与 SSRF 预检冲突**：本机开有 TUN 类代理（fake-ip DNS，example.com
解析为 198.18.0.110 保留段），OpenClaw 浏览器 SSRF 预检将其归类为「私有网络」，
默认策略拦截一切导航。修复：`browser.ssrfPolicy.dangerouslyAllowPrivateNetwork=true`
（本机专属、Gateway 仅 loopback、仅本人可对话，风险可控；同时显式指定
`browser.executablePath` 为 Chrome）。

另：`browser.ssrfPolicy.hostnameAllowlist` 键名在当前版本报 Unrecognized key，
实际版本键为 `allowedHostnames`；因 fake-ip 场景白名单不适用，采用上述方案。

## 4. 遗留

- [ ] 如后续需要登录态站点的自动化，再评估 `user`/`chrome` 配置文件（existing-session）。
