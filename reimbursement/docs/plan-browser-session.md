# 开发方案一：浏览器扩展交出会话，服务端照旧办单

状态：**方案，未实现**（2026-10-27 起草）。另一方案见 [方案二：全部在扩展中运行](plan-extension-app.md)。

## 1. 目标与边界

**目标**：多用户部署（`REIM_DEPLOYMENT=server`）时，用户不再把学校密码交给本服务。用户在学校官方页面自己登录，由 Chrome 扩展把登录状态交给服务端，之后的办单、查询、打印、OCR 全部和现在一样在服务端执行。

**能保证的**：

- 用户的密码只输入在 `ids.shanghaitech.edu.cn` 上，本服务从头到尾不经手。用户自己可以核实这一点：本站的页面上没有密码框（服务端设置为只允许浏览器登录时）。
- 服务端拿到的是有期限的会话：用户在学校退出登录，或会话超时后就失效，不能拿去登录别的地方，也不能改密码。

**不能保证的（要如实告诉用户）**：

- 会话有效期间，服务端仍然能以用户身份调用 OA。这一点和现在一样，只是没有了密码。
- 如果交出的是 `CASTGC`（见第 3 节），服务端在持有它期间能为任何接入统一身份认证的系统换取票据，不只是 OA。本方案的设计是换完 OA 需要的会话后立刻丢弃它（第 5.3 节），但用户只能信任服务端确实这样做了，没法自己核实。

**不做的**：本机版（`REIM_DEPLOYMENT=local`）不变，仍然用账号密码登录；验证码流程保留，供密码登录使用。

## 2. 总体流程

```mermaid
sequenceDiagram
  participant U as 用户
  participant IDS as ids.shanghaitech.edu.cn
  participant P as 报销助手页面
  participant X as 扩展
  participant S as 报销助手服务端
  U->>IDS: 在官方页面登录（密码只到这里）
  U->>P: 点“用浏览器登录”
  P->>S: POST /api/oa/login/handoff（取一次性凭证）
  S-->>P: handoff（60 秒有效，绑定本浏览器会话）
  P->>X: chrome.runtime.sendMessage(扩展 ID, {handoff})
  X->>U: 弹窗：将把哪些 Cookie 交给哪个地址
  U->>X: 确认
  X->>X: chrome.cookies.getAll 读取白名单内的 Cookie
  X-->>P: {cookies}
  P->>S: POST /api/oa/login/browser {handoff, cookies}
  S->>IDS: 凭 CASTGC 换门户票据与 BPM 票据（服务端自己的会话）
  S-->>P: 登录结果（账号、姓名、步骤）
```

## 3. 交出哪些 Cookie：两种做法，先实测再定

学校登录涉及的 Cookie（见 [无浏览器登录](http-login.md)）：

| 站点 | Cookie | 作用 |
| --- | --- | --- |
| `ids.shanghaitech.edu.cn` | `CASTGC`（Path=/authserver） | 单点登录凭据，用来给各系统签发票据 |
| | `JSESSIONID`、`route` | CAS 自身的会话和负载均衡 |
| `egate-new.shanghaitech.edu.cn` | `WISCPSID`、`casp-portal`、`COM.WISEDU.CASP.*` | 门户会话 |
| `sapbpm-new.shanghaitech.edu.cn` | `ShanghaiTech`（Path=/bpm-new） | BPM 报销系统会话 |

**做法 A（推荐）：只交 `CASTGC`（加上实测需要的 `route`/`JSESSIONID`）**

服务端凭它为自己签发门户和 BPM 的票据，得到**和用户浏览器互不相干的**门户会话和 BPM 会话。

- 优点：用户一边在浏览器里用 OA、一边让服务端办单，两边互不干扰（OA 对同一会话上重叠的请求回“登录超时”，见 `src/server/oa-session.ts` 的 `queue`）。服务端还能像现在一样开第二个 BPM 会话做只读查询（`OaHttpClient.fork`）。
- 缺点：`CASTGC` 权限最大。缓解办法见第 5.3 节：换完会话就丢弃。

**做法 B（备选）：只交门户和 BPM 的会话 Cookie，不交 `CASTGC`**

- 优点：服务端从头到尾只能访问门户和 BPM。
- 缺点：和用户浏览器共用同一个 BPM 会话，用户同时在浏览器里操作 OA 时会互相打断；服务端开不了第二个 BPM 会话（`read()` 会退回到 `shared` 模式，查询要等任务）；BPM 会话一过期就只能让用户重新授权。

扩展和服务端都按“Cookie 白名单”实现，两种做法只是白名单不同，可以做成服务端配置（`REIM_BROWSER_COOKIES=sso|service`），实测后再定默认值。

## 4. 第 0 阶段：实测（先做，约 0.5–1 天）

用一个最小扩展（只有读 Cookie、打印到控制台）加一段 Node 脚本（`npm run oa:login` 的变体，用导入的 Cookie 代替密码），在真实环境里逐项确认。**任何一项不通过，都要回头修改方案**：

| # | 要确认的 | 怎么测 | 不通过怎么办 |
| --- | --- | --- | --- |
| 1 | 只凭 `CASTGC`，服务端能换到门户会话 | 种入 `CASTGC`，`GET /authserver/login?service=egate…`，应该直接 302 到 `ticket=ST-…`，`getLoginUser` 返回本人 | 加上 `JSESSIONID`/`route` 再试；仍不行就改用做法 B |
| 2 | 同上，能换到 BPM 会话 | `establishBpmSession` 成功，拿到 `csrfToken` | 同上 |
| 3 | 会话不绑定 IP | 浏览器走 VPN 或家里网络登录，服务端在校内机房使用 | 绑定 IP 的话，此方案不可用，只能用方案二 |
| 4 | 会话不绑定 User-Agent | 服务端用默认 UA（`http-login.ts` 的 `USER_AGENT`），和用户浏览器不一样 | 扩展把 `navigator.userAgent` 一起交过来 |
| 5 | 丢弃 `CASTGC` 后，门户和 BPM 会话还能继续用 | 换完会话后删掉 jar 里的 `CASTGC`，再跑一次查询和保存 | 只能在内存里保留 `CASTGC`，并在文档里如实说明 |
| 6 | 用户在浏览器里退出学校登录后，服务端的会话会怎样 | 浏览器点退出，服务端继续查询 | 两种结果都可以接受，记录下来写进页面说明 |
| 7 | 浏览器和服务端同时操作（做法 A） | 服务端跑保存，同时浏览器里打开报销单查询 | 不独立的话，页面提示“办单期间不要在 OA 里操作” |
| 8 | 会话能维持多久 | 记录空闲多久后失效、持续使用能维持多久 | 决定页面上“重新授权”提示的文案和时机 |
| 9 | 学校开了二次认证（短信、扫码）的账号 | 用这种账号登录后授权 | 正好是密码方式做不到、本方案能做到的，记下来作为卖点 |

## 5. 服务端改动

### 5.1 `src/automation/http-login.ts`

- `CookieJar` 加 `seed(cookies)`：按扩展给的 `{name, value, domain, path, secure, httpOnly, expirationDate}` 写入 jar，复用 `COOKIE_DOMAIN` 检查，只接受 `*.shanghaitech.edu.cn`，丢弃已过期的。
- 加 `CookieJar.remove(name, domain)`，供 5.3 丢弃 `CASTGC` 时用。
- 加 `loginWithBrowserSession(cookies, client?)`：种入 Cookie 后走和 `loginWithPassword` 相同的第一步（`GET serviceLoginUrl(EGATE_SERVICE)`）。如果最后还停在 `ids` 的登录页，就抛新错误 `browser_session_missing`（“浏览器里没有有效的学校登录，请先在学校门户登录”）。如果到了门户，就调 `verifyEgateUser`。
- `verifyEgateUser` 目前要求账号和输入的用户名一致。浏览器登录时没有输入用户名，加一个参数允许“不指定、以门户返回的为准”。
- 新错误码加进 `errors` 表，文案用中文，风格和现有的一致。

### 5.2 `src/server/oa-session.ts`

- 加 `signInWithBrowser(body)`：校验 `handoff`（见 5.4）和 `cookies`（数组，最多 20 条，名字和域名都要在白名单里，每个值不超过 4 KB），`reset()` 之后调用 `loginWithBrowserSession`，再走 `establishBpmSession`，最后复用 `finishLogin`。
- `LoginEvidence` 加 `method: 'password' | 'browser'`，`steps` 按方式写不同的文案，例如“浏览器中的学校登录经扩展授权”“门户确认账号”“BPM 单点登录完成（服务端自己的会话）”。
- `fail()` 处理 `authentication` 时，浏览器登录的会话提示改为“学校登录已失效，请在学校门户重新登录后，再点‘用浏览器登录’”。服务端没有密码，不能自己重新登录。

### 5.3 换完会话就丢弃 `CASTGC`（做法 A）

登录时依次：换门户会话 → 换主 BPM 会话 → **立即**换只读查询用的第二个 BPM 会话（现在是第一次查询时才 `fork()`，改为登录时就开好）→ 从两个 jar 里删掉 `ids` 域的全部 Cookie。

之后服务端只持有门户和 BPM 的会话。代价是 BPM 会话失效后不能自动续上（现在 `read()` 遇到 `authentication` 会重新 `fork()`），只能让用户重新授权。是否这样做取决于第 0 阶段第 5 项的结果。

### 5.4 一次性凭证 `handoff`

防止别的网站骗用户的扩展把 Cookie 交出去，或者把用户 A 的 Cookie 塞进用户 B 的会话。

- `POST /api/oa/login/handoff`（要求 CSRF）：生成 32 字节随机值，存进这个浏览器会话，60 秒有效，只能用一次。
- 扩展只把 Cookie 交给发起请求的页面（`sender.origin` 必须在扩展的允许列表里），页面再连同 `handoff` 一起 POST 回服务端。
- `POST /api/oa/login/browser`：`handoff` 不匹配、过期或已用过一律 403。

另一种做法是扩展直接 POST 给服务端，Cookie 不经过页面 JS。但这样服务端要单独为 `chrome-extension://<id>` 放开 Origin 检查（`app.ts` 现在只接受本站 Origin）。页面已经有严格的 CSP（`script-src 'self'`），而且页面和服务端本来就是同一方，所以选简单的做法：经页面转交。

### 5.5 路由与配置

- `src/server/oa-api.ts` 的 `handleOaRoute` 加 `POST /api/oa/login/handoff` 和 `POST /api/oa/login/browser`。
- `src/server/deployment.ts` 加：
  - `REIM_LOGIN_METHODS`：`password`、`browser` 或两者，用逗号分隔。默认 local 为 `password`，server 为 `password,browser`；**稳定后 server 的默认改为只有 `browser`**。只有 `browser` 时 `signIn` 直接 404，页面不显示密码框。这才是对用户可见的承诺。
  - `REIM_EXTENSION_ID`：扩展 ID，经 `/site.json` 告诉页面，页面据此调用 `chrome.runtime.sendMessage`。
  - `REIM_BROWSER_COOKIES`：`sso`（做法 A）或 `service`（做法 B），决定服务端接受的 Cookie 白名单。
- `/api/session` 的返回加 `loginMethods`，页面据此决定显示哪些登录方式。
- `src/infrastructure/usage-stats.ts`：登录次数按方式分开统计（不记录账号以外的任何信息，和现在一样）。

### 5.6 不改的

各报销类型的请求链（`http-fill.ts`、`travel/`、`http-submit.ts` 等）、`OaApi`、任务服务、打印、OCR 一律不动。**请求基准（`tests/fixtures/golden/*.json`）必须一字不变**，这是确认本方案没有改变办单行为的硬标准。

## 6. 扩展

### 6.1 目录与文件

放在仓库的 `extension/` 下，和服务端同版本发布：

```
extension/
  manifest.json          # 由 scripts/build-extension.mjs 按部署地址生成
  background.js          # service worker：接收页面消息、打开确认窗口、读 Cookie
  confirm.html / .js     # 确认窗口：列出 Cookie 名、来源站点、交给哪个地址
  popup.html / .js       # 工具栏弹窗：当前是否已登录学校、打开学校门户、打开报销助手
  icons/
```

不用框架，不打包，原生 JS，几百行以内，方便任何人审查。

### 6.2 `manifest.json`

```json
{
  "manifest_version": 3,
  "name": "报销助手 · 浏览器登录",
  "version": "与 package.json 一致",
  "permissions": ["cookies"],
  "host_permissions": ["https://ids.shanghaitech.edu.cn/*"],
  "externally_connectable": { "matches": ["https://reim.example.edu.cn/*"] },
  "background": { "service_worker": "background.js" },
  "action": { "default_popup": "popup.html" }
}
```

- 做法 B 时 `host_permissions` 改为门户和 BPM 两个站点，不要 `ids`。
- 本机调试版另加 `http://127.0.0.1/*`。Chrome 的匹配模式不区分端口，正式版不要带这一项。
- `externally_connectable.matches` 只写正式部署地址。地址由构建脚本从 `REIM_PUBLIC_ORIGIN` 生成，不手写。
- 不申请 `tabs`、`storage`、`<all_urls>`，安装时 Chrome 只提示“读取和更改 ids.shanghaitech.edu.cn 上的数据”。

### 6.3 `background.js` 的逻辑

1. `chrome.runtime.onMessageExternal`：先检查 `sender.origin` 在允许列表里（`externally_connectable` 已经限制过一次，这里再查一次），消息格式必须是 `{type: 'handoff', handoff: 64 位十六进制}`，否则忽略。
2. 用 `chrome.windows.create({type: 'popup', url: 'confirm.html?…'})` 打开确认窗口，显示：
   - 交给哪个地址（`sender.origin`）；
   - 会交出哪些 Cookie（名字和所属站点，**不显示值**）；
   - 一句说明：“报销助手将以您的身份办理报销，直到您在学校门户退出或会话过期。您的密码不会交出。”
3. 用户点“允许”后：`chrome.cookies.getAll({url})` 逐个站点读取，只保留白名单里的名字，对 `sendResponse` 回复 `{cookies}`。用户点“拒绝”或关闭窗口则回复 `{denied: true}`。
4. 浏览器里没有有效的 `CASTGC`（或做法 B 的会话 Cookie）时，直接回复 `{loggedOut: true}`，页面提示用户先登录。
5. 不保存任何东西，不发任何网络请求（做法 A 下扩展连 `fetch` 都不需要）。

### 6.4 无痕窗口

`chrome.cookies.getAll` 要指定 `storeId`，取 `sender.tab` 所在的 Cookie 存储。这样在无痕窗口里打开报销助手时，读的也是无痕窗口的学校登录。扩展默认不在无痕模式下运行，要在页面说明里告诉用户。

## 7. 页面改动（`public/js/login.js`、`easy-v2.html`）

- 登录区按 `loginMethods` 显示：“用浏览器登录（推荐）”按钮，和/或原来的账号密码表单。
- 点按钮后：
  1. 用 `chrome.runtime.sendMessage(扩展 ID, {type: 'ping'})` 检测扩展。没装就显示安装说明和链接。
  2. `POST /api/oa/login/handoff` 取凭证，再发给扩展。
  3. 收到 `loggedOut`：显示“请先在学校门户登录”，并给出新标签页打开 `https://ids.shanghaitech.edu.cn/authserver/login?service=https://egate-new.shanghaitech.edu.cn/login` 的链接。用户回来再点一次即可。
  4. 收到 `cookies`：`POST /api/oa/login/browser`，成功后调用现有的 `enter(status.login)`。
- 登录证明区（`login-proof-title`、`login-steps`）显示“由浏览器中的学校登录授权”及对应步骤。
- 退出：仍是 `POST /api/oa/logout`，结束的只是服务端的会话。加一句说明：要让会话彻底失效，请同时在学校门户退出。

## 8. 测试

| 层 | 内容 | 文件 |
| --- | --- | --- |
| 单元 | `CookieJar.seed` 的域名过滤、过期过滤、和 `store` 写入的 Cookie 一起时的行为 | `tests/http-login.test.cjs` |
| 单元 | `loginWithBrowserSession`：用桩服务器模拟 CAS 直接签发票据、停在登录页、门户账号不一致三种情况 | 同上 |
| 服务端 | `handoff` 的过期、重复使用、跨会话使用、Cookie 白名单与大小限制、`REIM_LOGIN_METHODS` 为只有 `browser` 时密码登录返回 404 | `tests/easy-oa.test.cjs` |
| 服务端 | 丢弃 `CASTGC` 后 jar 中不再有 `ids` 域的 Cookie；会话失效时的提示文案 | 同上 |
| 请求基准 | 现有基准**不更新**，全部通过 | `tests/fixtures/golden/` |
| 页面 | 在 Playwright 中模拟 `chrome.runtime.sendMessage`：未安装、未登录学校、用户拒绝、成功四条流程，核对页面发给服务端的请求体 | `tests/easy-page.spec.ts` |
| 扩展 | Playwright 以 `--load-extension` 启动 Chromium，在桩站点上种 Cookie，走一遍确认窗口，核对交出的 Cookie 只有白名单内的 | `tests/extension.spec.ts`（新） |
| 实网 | 第 0 阶段的全部项目；之后用小额单据各试一次“只保存”和提交 | 手工，记录进 `docs/http-login.md` |

## 9. 发布

1. **内测**：`scripts/build-extension.mjs` 生成 zip。同事在 `chrome://extensions` 打开“开发者模式”，选“加载已解压的扩展程序”。扩展 ID 由 manifest 里的 `key` 固定，免得每台电脑不一样。
2. **正式**：上架 Edge 加载项商店（国内能直接访问，注册免费，Chrome 也能装）。如有需要再上架 Chrome 应用商店（一次性 5 美元，国内访问需要翻墙）。上架后扩展 ID 以商店分配的为准，写进 `REIM_EXTENSION_ID`。
3. `CHANGELOG.md` 和 `docs/deployment.md` 写明：扩展的版本和服务端的版本一起发布；扩展的完整源码就是仓库里的 `extension/`，商店里的版本可以下载下来对照。

## 10. 里程碑与工作量（一人估计）

| 阶段 | 内容 | 估计 |
| --- | --- | --- |
| 0 | 实测（第 4 节） | 0.5–1 天 |
| 1 | 服务端：`seed`、`loginWithBrowserSession`、`signInWithBrowser`、`handoff`、配置、单元测试 | 2 天 |
| 2 | 扩展：manifest 生成、background、确认窗口、弹窗 | 1–2 天 |
| 3 | 页面：登录区、各种提示、页面测试 | 1 天 |
| 4 | 扩展自动化测试、文档、内测 | 1–2 天 |
| 5 | 稳定后：server 默认只开 `browser` 登录，上架商店 | 0.5 天 + 审核时间 |

合计约 **1–1.5 周**。

## 11. 风险

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| 会话绑定 IP 或 UA（第 0 阶段第 3、4 项） | 方案不可用 | UA 可以由扩展交过来；IP 绑定则改走方案二 |
| 学校调整 CAS（改 Cookie 名、加设备指纹） | 浏览器登录失效 | 白名单放在服务端配置里，可以不重新发扩展；密码登录作为备用暂时保留 |
| 用户以为“装了扩展就绝对安全” | 预期不符 | 确认窗口和页面说明都写清楚：会话有效期间服务端能代为操作 |
| 扩展被冒充（别人发一个同名扩展） | 用户把 Cookie 交给别人 | 只从商店或项目页面分发；页面只对 `REIM_EXTENSION_ID` 发消息；在页面上公布扩展 ID |
| 别的网站诱导扩展交出 Cookie | 会话被盗 | `externally_connectable` 只允许本站；每次都要用户在确认窗口里点允许；`handoff` 一次性且绑定会话 |
