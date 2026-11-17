# 开发方案二：报销助手整个运行在浏览器扩展中

状态：**方案，未实现**（2026-10-27 起草）。较小的另一方案见 [方案一：扩展交出会话，服务端照旧](plan-browser-session.md)。

## 1. 目标与边界

**目标**：报销助手作为一个 Chrome 扩展运行。所有发给 OA 的请求都由用户自己的浏览器、用用户自己的学校登录发出。发票和票据的解析、OCR、打印也都在用户浏览器里完成。**用户的密码、会话、发票和报销数据都不会到达开发者的任何服务器。**

**能保证的**：

- 开发者在技术上接触不到用户凭据，因为根本没有经手的服务器。用户只需要信任扩展的代码，而代码公开，商店里的版本也可以下载下来逐行对照。
- 不需要运维多用户服务器，也不受服务器容量限制。

**不能保证的**：

- 扩展更新时，新版本可能被改坏或植入恶意代码。应对是把版本更新透明化（第 10 节），但用户仍要信任发布者，和信任任何一个装在电脑上的软件一样。
- 扩展运行期间，它能做用户自己能在 OA 上做的任何事。这是功能本身决定的。

**不做的**：

- 保留现有的 Node 服务端（本机版和开发调试用），**两边共用同一份请求链代码**（第 4 节），请求基准测试同时保证两边的行为。
- 不迁移的部分：Playwright 浏览器执行器（备用路径）、批次草稿 CLI、DeepSeek 方案整理（一键报销页面用不到，而且 API 密钥不能放进扩展）、`/admin` 使用统计（见第 9 节）。

## 2. 总体结构

```mermaid
flowchart LR
  subgraph 用户的浏览器
    Tab[学校门户标签页<br/>用户自己登录] -.共用 Cookie.- Store[(浏览器 Cookie)]
    subgraph 扩展
      App[app.html<br/>现有页面 public/] --> Router[页面内路由<br/>代替 /api/*]
      Router --> Core[共用核心<br/>请求链 + 领域规则]
      Core --> Transport[FetchTransport]
      Router --> Local[PDF / OCR / 打印 / 存储]
      SW[service worker<br/>请求头改写规则]
    end
    Transport --> Store
  end
  Transport -->|fetch，带用户自己的 Cookie| OA[ids / egate / BPM]
```

- **`app.html`**：扩展自己的页面（`chrome-extension://<id>/app.html`），点工具栏图标打开。界面直接用现有的 `public/easy-v2.html` 和 `public/js/*`。
- **页面内路由**：`public/js/core.js` 的 `api(method, path, body)` 是页面访问服务端的唯一入口。扩展里把它换成一个在页面内分发的路由，接口路径和返回格式与现在的 `/api/oa/*` 完全一致，所以各报销类型的页面模块**不用改**。
- **共用核心**：`src/automation/` 的请求链和 `src/domain/` 的规则，改成不依赖 Node 后，用 esbuild 打包进扩展。
- **service worker**：只负责注册请求头改写规则（第 5.3 节），不跑任务。Manifest V3 的 service worker 空闲约 30 秒就会被浏览器关掉，任务必须在 `app.html` 里跑。

## 3. 第 0 阶段：实测（先做，约 1–2 天）

在扩展页面里用 `fetch` 手工发几个关键请求，逐项确认。**第 1–4 项任何一项走不通，本方案就要大改或放弃**：

| # | 要确认的 | 怎么测 | 不通过怎么办 |
| --- | --- | --- | --- |
| 1 | 扩展页面发 `fetch(…, {credentials: 'include'})` 时会带上学校 Cookie | 浏览器里登录门户后，扩展调 `getLoginUser` | 检查 SameSite 和第三方 Cookie 设置；Chrome 对有 `host_permissions` 的扩展请求按第一方处理，需要实测确认 |
| 2 | BPM 接受扩展发出的 POST | 保存一次空单的经费（用测试单据） | 多半是 `Origin`/`Referer` 的问题，用第 5.3 节的规则改写后再试 |
| 3 | 上传发票（multipart）可用 | 走一次 `invoice-upload` | 检查 `Content-Type` 的 boundary 是否被保留 |
| 4 | 会话失效能识别出来 | 浏览器里退出学校登录，扩展再发 `.ajax` 请求 | `redirect: 'manual'` 时拿到的是 `opaqueredirect`，据此判定失效（第 5.2 节） |
| 5 | 和用户自己标签页的冲突有多严重 | 扩展跑保存，同时在另一个标签页打开 BPM | 页面提示“办单期间不要在其他标签页操作 OA”，并识别“登录超时”后给出明确提示 |
| 6 | 浏览器里没有 BPM 会话时，扩展能否自己完成 CAS 单点登录 | 只登录门户，扩展请求 BPM 页面，应当自动 302 到 `ids` 再回来 | `fetch` 能自动跟随这些跳转；不行就打开一个后台标签页让浏览器完成 |
| 7 | PaddleOCR 能在浏览器里跑，速度可以接受 | 用 onnxruntime-web 跑一张酒店水单扫描件 | 太慢就默认关闭 OCR，只保留有文字层的 PDF 解析 |

## 4. 共用核心：把请求链改成不依赖 Node

现在的请求链只通过 `OaHttpClient.request()` 访问网络，不读写文件（`src/automation/http-*.ts`、`travel/`、`invoice-claim.ts` 都没有引用 `fs`、`path`），改动集中在下面几处。

### 4.1 抽出传输接口

```ts
// src/automation/transport.ts（新）
export interface OaResponse { url: string; status: number; headers: Headers; bytes: Uint8Array; text: string }
export interface OaTransport {
  account?: OaAccount;
  request(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array;
    maxRedirects?: number; followRedirects?: boolean }): Promise<OaResponse>;
}
```

- 现在的 `OaHttpClient`（自己管理 `CookieJar`、自己跟随跳转、限制只访问三个学校主机）实现这个接口，Node 端行为不变。
- 扩展里加 `FetchTransport` 实现同一接口（第 5 节）。
- 请求链里的 `type OaHttpClient` 全部改成 `OaTransport`。`jar`、`toStorageState`、`fork` 只在服务端用（`apply-money-api.ts`、`oa-session.ts`、`login.ts`），留在 `OaHttpClient` 上。

### 4.2 去掉 Node 专用 API

| 位置 | 现在 | 改为 |
| --- | --- | --- |
| `http-fill.ts`、`travel/request.ts` | `import { randomBytes, webcrypto } from 'crypto'` | `globalThis.crypto.getRandomValues` 和 `globalThis.crypto.subtle`（Node 22 也有，服务端不受影响） |
| 同上的 multipart 拼装 | `Buffer.concat`、`Buffer.from` | `TextEncoder` 加 `Uint8Array` 拼接，放在一个小工具函数里 |
| `OaResponse.bytes` | `Buffer` | `Uint8Array`；用到 `.toString('base64')` 的地方（如验证码图片）改用工具函数 |
| `http-login.ts` 的 `encryptPassword` | `createCipheriv` | 扩展用不到密码登录，留在服务端专用的文件里，不打包进扩展 |

每改一处，都跑 `npm test`。**请求基准（`tests/fixtures/golden/*.json`）必须一字不变**，这是确认重构没有改变发给 OA 的请求的硬标准。

### 4.3 打包

- 加开发依赖 `esbuild`，新脚本 `npm run build:extension`：把 `extension/src/*.ts` 和用到的 `src/automation/`、`src/domain/` 打包到 `extension/dist/`，再复制 `public/` 下的页面和样式。
- esbuild 设置 `platform: 'browser'`。一旦有模块误引用了 Node 内置模块，打包就会报错。把这一步加进 CI，防止以后又混进 Node 专用代码。

## 5. `FetchTransport`：在浏览器里发 OA 请求

### 5.1 基本做法

```ts
fetch(url, { method, body, credentials: 'include', redirect: followRedirects === false ? 'manual' : 'follow',
  headers: { ...除禁止设置的请求头以外的部分 } })
```

- Cookie 由浏览器自动带上和保存，扩展不管理 Cookie，也不需要 `cookies` 权限。
- 发请求前检查目标主机只能是 `ids`、`egate-new`、`sapbpm-new` 三个之一，和 `OaHttpClient` 的检查一致。

### 5.2 跳转

浏览器里拿不到跳转的 `Location`，这和服务端的做法不同：

- `followRedirects: false`（API 请求，跳转就说明会话失效）：用 `redirect: 'manual'`，响应类型为 `opaqueredirect` 时，按 `authentication` 错误处理，和现在的语义一致。
- 普通页面请求：用 `redirect: 'follow'`，事后检查 `response.url` 的主机仍在白名单里，否则报 `unexpected_redirect`。浏览器会自己跟随 CAS 单点登录的跳转（第 0 阶段第 6 项）。
- `maxRedirects` 由浏览器控制（上限 20 次），不再自己计数。

### 5.3 浏览器禁止页面设置的请求头

请求链会设置 `referer` 和 `origin`（如 `http-bpm.ts` 的 `origin: BPM_ORIGIN, referer: document.url`），还有 `user-agent`。在 `fetch` 里这些都会被浏览器忽略或改写。扩展 POST 时浏览器会带上 `Origin: chrome-extension://<id>`，BPM 可能据此拒绝请求。

做法：用 `chrome.declarativeNetRequest`（权限 `declarativeNetRequestWithHostAccess`）：

- 一条固定规则：发往三个学校主机、且来自本扩展的请求，`Origin` 改成目标站点自己的 origin。
- `Referer` 每个请求都不一样。请求链是逐个串行发送的，所以每次发请求前，用 `updateSessionRules` 把一条“`Referer` = 本次的值”的规则装上，请求结束后撤掉。`FetchTransport.request` 内部封装好，请求链感知不到。
- `user-agent` 不改，就用浏览器自己的（和用户平时访问 OA 的一样，反而更自然）。

### 5.4 和用户自己的 OA 标签页共用会话

扩展和用户打开的 OA 标签页用的是同一组 Cookie，也就是同一个 BPM 会话。OA 对同一会话上重叠的请求回“登录超时”（`oa-session.ts` 的 `queue` 注释）：

- 扩展内部仍然用 `serial` 队列，保证自己发的请求不重叠。
- 页面在任务执行时显示：“办单期间请不要在其他标签页操作 OA”。
- 收到“登录超时”时，提示用户关闭其他 OA 标签页后重试，不自动重试写操作（和现在的原则一致）。
- 现在服务端为只读查询开的第二个 BPM 会话（`OaSession.read`），在扩展里开不出来（同一个浏览器只有一组 Cookie）。所以扩展相当于一直处在 `shared` 模式：查询要排在任务后面。页面要相应提示“任务执行中，查询会稍后返回”。

（高级做法：扩展用 `credentials: 'omit'` 自己管理一套 Cookie，从而拥有独立的会话。这需要 `webRequest` 读 `Set-Cookie`、`declarativeNetRequest` 注入 `Cookie`，复杂且脆弱，第一版不做。）

## 6. 页面内路由：代替服务端

新建 `extension/src/router.ts`，实现现在页面用到的全部接口，路径和返回格式不变。按现有的服务端模块一一对应：

| 现在的服务端 | 扩展里 | 说明 |
| --- | --- | --- |
| `app.ts` 的 `/api/session` | 直接返回固定内容 | 没有 CSRF（同一页面内调用，不经过网络），`liveEnabled` 由扩展设置项控制，默认关闭 |
| `oa-session.ts` 的 `OaSession` | `BrowserSession` | 没有密码登录和验证码；“登录”就是调 `getLoginUser`，失败时提示用户去门户登录，并给出打开门户的按钮；保留 `serial`、`ownerStatus`、`fail` |
| `oa-api.ts` 的 `OaApi` | 原样复用大部分逻辑 | 经费、票夹、供应商、打印列表这些都只调请求链 |
| `apply-money-api.ts` | 改写 | 现在依赖 `JobService`、`JobStore`（写 `data/jobs/` 下的文件）和 worker 进程；扩展里改成在页面内直接调 `fillFormHttp`/`submitFormHttp`，任务状态存 IndexedDB |
| `travel-api.ts` | 基本复用 | 本来就是内存里的一次填写 |
| `/api/invoices/inspect`、`/split` | `pdfjs-dist` + `pdf-lib` | 第 7 节 |
| `/api/travel/parse`、`/itinerary` | 同上，加 OCR | 第 7 节 |

`public/js/core.js` 的 `api()` 改成：先检查一个全局开关（扩展页面里设置），有就交给路由，没有就照旧 `fetch`。这样同一份页面代码在服务端版和扩展版里都能用。

## 7. 本地处理：PDF、OCR、打印、存储

| 功能 | 现在 | 扩展里 |
| --- | --- | --- |
| 发票 PDF 取文字 | `pdf-parse`（内含旧版 pdf.js） | `pdfjs-dist`，worker 文件打包进扩展；`invoice-pdf.ts` 里按行拼文字的逻辑（`invoiceTextRows` 等）原样复用，只换取文字的那一层 |
| 拆分多发票 PDF | `pdf-lib` | 同一个库，浏览器里能直接用 |
| 扫描件 OCR | `paddleocr` + `onnxruntime-node`，模型约 22 MB | `onnxruntime-web`（WASM）。模型首次使用时从项目发布页下载，存进 Cache Storage，并校验 SHA-256；不打包进扩展，免得每次更新都要重新下载 22 MB。多线程 WASM 需要跨源隔离，在 manifest 里设置 `cross_origin_embedder_policy` 和 `cross_origin_opener_policy` |
| 打印文件 | `combinePrintPages` 拼 HTML，再用 Playwright 的无头 Chrome 生成 PDF（`print-pdf.ts`） | HTML 拼装原样复用；在扩展的沙箱页面（manifest 的 `sandbox`，不能执行脚本、不能联网）里打开，调用 `window.print()`；“下载 PDF”改为在打印对话框里选“另存为 PDF”。不用 `chrome.debugger` 的 `printToPDF`，因为它会让浏览器顶部一直显示“正在调试此浏览器”，还要申请很吓人的权限 |
| “已点击打印”标记（`print-marks.ts`） | 服务端按账号存文件 | `chrome.storage.local`，按账号分键 |
| 复用模板 | 页面的 `localStorage` | 不变（扩展页面也有 `localStorage`），或者迁到 `chrome.storage.local` |
| 任务列表与进度 | `JobStore` 写文件 | IndexedDB；只保存状态和步骤，不保存发票 PDF |

## 8. 长任务

- 任务在 `app.html` 里运行。标签页关闭，任务就停止。执行期间注册 `beforeunload`，提醒“任务执行中，关闭会中断”。
- 中断后，页面重新打开时从 IndexedDB 读出“执行中但已中断”的任务，标为“已中断，请在 OA 中核对”，不自动续跑。这和现在服务端重启后的处理原则一致（`store.recover`）。
- 一个浏览器同时只开一个 `app.html`：用 `navigator.locks` 抢锁，第二个标签页提示“已在另一个标签页打开”，免得两个标签页同时往同一个 BPM 会话发请求。

## 9. 权限、隐私与统计

### 9.1 `manifest.json`

```json
{
  "manifest_version": 3,
  "name": "报销助手 · Reimbursement Copilot",
  "permissions": ["declarativeNetRequestWithHostAccess", "storage", "unlimitedStorage"],
  "host_permissions": [
    "https://ids.shanghaitech.edu.cn/*",
    "https://egate-new.shanghaitech.edu.cn/*",
    "https://sapbpm-new.shanghaitech.edu.cn/*"
  ],
  "background": { "service_worker": "sw.js" },
  "action": {},
  "sandbox": { "pages": ["print.html"] },
  "content_security_policy": { "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
  "cross_origin_embedder_policy": { "value": "require-corp" },
  "cross_origin_opener_policy": { "value": "same-origin" }
}
```

- **不需要 `cookies` 权限**：扩展从不读取 Cookie 的值，只是让浏览器在请求时自动带上。可以在商店说明里明确告诉用户这一点。
- 不申请 `tabs`、`<all_urls>`、`debugger`、`scripting`，也不注入任何内容脚本。
- 安装时 Chrome 只提示“读取和更改 shanghaitech.edu.cn 三个网站上的数据”。
- OCR 模型的下载地址要加进 `host_permissions`，或者改用不受限制的 `fetch`（模型是公开文件，不带 Cookie）。

### 9.2 统计

`/admin` 的使用统计在扩展里没有服务端可以上报。可选做法：默认关闭，用户在设置里主动开启后，每天发一次匿名计数（只有次数，没有账号）。这样又需要一个小服务端。**建议第一版不做**，用商店的安装量代替。

## 10. 发布与更新的透明度

1. **内测**：`npm run build:extension` 生成 zip，同事用开发者模式加载。用 manifest 的 `key` 固定扩展 ID。
2. **正式**：上架 Edge 加载项商店（国内可访问、注册免费），视需要再上架 Chrome 应用商店。
3. **可复现构建**：固定 esbuild 版本和 `package-lock.json`，发布说明里写出每个版本的 zip 的 SHA-256 和对应的 Git 标签。任何人在该标签上跑 `npm ci && npm run build:extension` 都应该得到完全相同的文件，可以拿来和商店版本对照。
4. 每次更新在 `CHANGELOG.md` 里写清楚改了什么，尤其是权限和网络请求有没有变化。权限一旦增加，Chrome 会自动停用扩展，让用户重新确认。

## 11. 测试

| 层 | 内容 |
| --- | --- |
| 共用核心 | 现有的 `tests/*.test.cjs` 和请求基准全部照旧通过（服务端用 `OaHttpClient`） |
| `FetchTransport` | 用桩 `fetch` 测：`opaqueredirect` 判为会话失效；跳转到白名单外的主机报错；Referer 规则在请求前装上、结束后撤掉；串行队列 |
| 请求基准（扩展侧） | 新增一个测试：用 `FetchTransport` 加桩 `fetch` 跑典型请求链，记录的请求与现有基准逐字段比对，确认浏览器里发出的请求和服务端一致（忽略 `user-agent` 和 Cookie） |
| 页面内路由 | 复用 `tests/easy-page.spec.ts` 的流程，在扩展页面里跑一遍 |
| 扩展整体 | Playwright 以 `--load-extension` 启动 Chromium，用桩站点代替学校主机（DNS 映射到本机），走完登录检测、用款申请单、差旅单、打印 |
| 浏览器兼容 | Chrome、Edge 最新两个版本；360、QQ 浏览器做一次手工冒烟测试 |
| 实网 | 第 0 阶段全部项目；之后两种报销单各用小额单据试一次“只保存”和提交 |

## 12. 里程碑与工作量（一人估计）

| 阶段 | 内容 | 估计 |
| --- | --- | --- |
| 0 | 实测（第 3 节） | 1–2 天 |
| 1 | 共用核心重构：传输接口、去掉 Node API、esbuild 打包，请求基准不变 | 3–4 天 |
| 2 | `FetchTransport`、请求头规则、扩展侧的请求基准测试 | 2–3 天 |
| 3 | 页面内路由：会话、查询、用款申请单任务（IndexedDB）、差旅单 | 4–5 天 |
| 4 | PDF、OCR、打印、存储 | 3–5 天（OCR 不确定性最大） |
| 5 | 扩展整体测试、兼容性、文档、内测 | 3 天 |
| 6 | 上架商店、可复现构建 | 1 天 + 审核时间 |

合计约 **4–5 周**。阶段 1 做完后即使不继续，服务端代码也更干净，不会白做。

**分步上线**：可以先只做“有文字层的 PDF 发票 + 用款申请单 + 打印”，OCR 和差旅单的扫描件解析放到第二版。这样 2.5–3 周就能出第一个可用版本。

## 13. 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| BPM 拒绝扩展发出的请求，而且改请求头也无效（第 0 阶段第 2 项） | 方案不可用 | 退回方案一 |
| Chrome 收紧扩展的第三方 Cookie 或请求头改写策略 | 某个版本起突然不能用 | 关注 Chrome 发布说明；在 Beta 版本上跑自动化测试；保留服务端版作为备用 |
| 和用户自己的 OA 标签页冲突（第 5.4 节） | 偶发“登录超时” | 提示用户，不自动重试写操作；以后可以考虑独立 Cookie 的高级做法 |
| 浏览器里的 OCR 太慢或内存不够 | 扫描件解析体验差 | 默认只解析有文字层的文件，OCR 设为可选 |
| 两套运行环境（服务端、扩展）维护成本翻倍 | 以后每次改动都要两边验证 | 共用核心加上两侧的请求基准测试；长期看可以只保留扩展版，服务端只留本机调试用 |
| 学校接口变化 | 和现在一样要跟着改 | 改共用核心一处，两侧同时生效 |

## 14. 和方案一的对比

| | 方案一（交出会话） | 方案二（全在扩展里） |
| --- | --- | --- |
| 开发者能否接触凭据 | 能接触到会话（不含密码） | 不能 |
| 用户需要信任什么 | 服务端运维者 + 扩展代码 | 只有扩展代码（可审查、可复现构建） |
| 工作量 | 1–1.5 周 | 4–5 周（最小版 2.5–3 周） |
| 服务端 | 继续运维多用户服务器 | 不需要 |
| 和用户自己的 OA 标签页冲突 | 做法 A 下没有冲突 | 有，需要提示用户 |
| 只读查询是否等待任务 | 不等（有第二个 BPM 会话） | 要等 |
| 一键下载 PDF | 有 | 改成在打印对话框里另存为 PDF |
| OCR | 服务端 CPU | 用户电脑，用的是 WASM，慢一些 |

可以先做方案一，尽快让用户不再交出密码；之后再按需要投入方案二。方案二第 1 阶段的重构对两种做法都有用，可以提前做。
