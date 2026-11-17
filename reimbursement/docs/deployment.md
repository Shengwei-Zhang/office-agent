# 多用户部署（服务器 + nginx）

默认（`REIM_DEPLOYMENT=local`）报销助手是一个人在自己电脑上用：只接受 `http://127.0.0.1` 的访问，所有标签页共用一个会话。设置 `REIM_DEPLOYMENT=server` 后，同一个服务经 nginx 供多人使用。

## 多用户模式做了什么

| 方面 | local（默认） | server |
| --- | --- | --- |
| 本地会话 | 全局一个，所有标签页共用 | 每个浏览器一个（随机 Cookie + 各自的 CSRF 令牌） |
| 学校 OA 登录 | 一个；再次登录会替换 | 每个浏览器各自登录，互不影响；退出只结束自己的 |
| 用款申请单任务 | 属于 `local`，全部可见 | 属于该浏览器会话，别人既看不到也停不了 |
| 境内差旅单 | 同时一张 | 每个用户同时一张，不同用户并行 |
| 用款申请单并行 | 同时一个 | 接口方式（默认）的任务不设总数上限，不同用户同时执行；同一用户的多张单逐个执行。只有需要启动浏览器的任务（`OA_HTTP_FILL=false`，或 `OA_HTTP_SUBMIT=false` 的提交）同时最多 `REIM_MAX_ACTIVE_JOBS` 个（默认 2） |
| 票据识别 | 不限 | 同时最多 `REIM_MAX_PARSES` 个（默认 CPU 核数 − 1），其余排队；扫描件的本机 OCR 每个占一个核数秒 |
| 发给 OA 的请求 | — | 同一登录的写请求仍逐个发送（OA 对重叠请求回“登录超时”），不同用户之间并行 |
| `.env` 中的 `OA_USERNAME`/`OA_PASSWORD` | 可用“使用已保存账号”登录 | 不提供，每人输入自己的账号密码 |
| 访问地址 | 只接受 `127.0.0.1`/`localhost` | 只接受 `REIM_PUBLIC_ORIGIN`（须 https；内网可设 `REIM_ALLOW_HTTP=true` 用 http），Host 与 Origin 均须一致 |
| Cookie | `HttpOnly; SameSite=Strict` | 另加 `Secure`（`REIM_ALLOW_HTTP=true` 时不加） |
| 空闲 | — | 会话空闲 `REIM_SESSION_IDLE_MINUTES`（默认 120）分钟后结束，学校登录随之结束；会话总数超过 `REIM_MAX_SESSIONS` 时最久未用的让位 |
| 任务以外的接口 | 演示任务、带账号密码的浏览器任务 | 关闭（`POST /api/jobs`、`/start` 返回 404） |

页面、报销流程和发给 OA 的请求两种模式完全相同（请求基准测试保证）。

## 配置

`.env`（不要把真实账号密码写进服务器上的 `.env`；server 模式不会使用它们）：

```bash
OA_LIVE_ENABLED=true
REIM_DEPLOYMENT=server
REIM_PUBLIC_ORIGIN=https://reim.example.edu.cn
REIM_TRUST_PROXY=true
REIM_SESSION_IDLE_MINUTES=120
REIM_MAX_SESSIONS=200
REIM_MAX_ACTIVE_JOBS=2
REIM_MAX_PARSES=3
PORT=4317
```

服务仍只监听 `127.0.0.1:4317`，只有同一台机器上的 nginx 能访问它。在 `deploy` 分支上 `npm run start`，页面地址为 `https://reim.example.edu.cn/Reim-Copilot`。

## nginx

```nginx
limit_req_zone $binary_remote_addr zone=reim_api:10m rate=10r/s;

server {
    listen 443 ssl http2;
    server_name reim.example.edu.cn;
    ssl_certificate     /etc/ssl/reim/fullchain.pem;
    ssl_certificate_key /etc/ssl/reim/privkey.pem;

    # Invoices and 票据 are up to 8 MB each, sent as base64 in JSON.
    client_max_body_size 12m;
    # A fill or the OCR of a scan can take a while.
    proxy_read_timeout 120s;
    proxy_send_timeout 120s;

    # Must be served at the root of the host: the page and API use absolute paths.
    location / {
        proxy_pass http://127.0.0.1:4317;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
    location /api/ {
        limit_req zone=reim_api burst=40 nodelay;
        proxy_pass http://127.0.0.1:4317;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
    # Request bodies hold passwords and invoices: never log them.
    access_log /var/log/nginx/reim.access.log;
}

server {
    listen 80;
    server_name reim.example.edu.cn;
    return 301 https://$host$request_uri;
}
```

### 内网 http（不配证书）

只在可信的内网使用、没有证书时，可以直接用 http，例如 `http://10.15.21.44:8080`：

```bash
REIM_PUBLIC_ORIGIN=http://10.15.21.44:8080
REIM_ALLOW_HTTP=true
```

```nginx
server {
    listen 8080;
    server_name 10.15.21.44;
    client_max_body_size 12m;
    proxy_read_timeout 120s;
    proxy_send_timeout 120s;
    location / {
        proxy_pass http://127.0.0.1:4317;
        proxy_http_version 1.1;
        # $http_host keeps the port (10.15.21.44:8080); $host would drop it and every request would get 403.
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
    access_log /var/log/nginx/reim.access.log;
}
```

此时会话 Cookie 不带 `Secure`，学校密码和发票在网络中**不加密**传输，服务启动时会打印提醒。`REIM_PUBLIC_ORIGIN` 须与浏览器地址栏完全一致（含端口）；同一服务要用多个地址访问时，用逗号分隔列出。

要点：`Host` 必须原样转发（服务据此核对访问地址）；必须是 https（否则 Cookie 带 `Secure` 后浏览器不会发送）；只能挂在域名根上，不能放在子路径下；只运行一个服务实例（任务、会话都在这个进程的内存里，`data/server.lock` 也只允许一个）。

## 更新与版本

每个版本在仓库中有标签（如 `v4.1.0`），改动见 `CHANGELOG.md`；`deploy` 分支始终是最新版本。更新时先停止服务，再：

```bash
git pull && npm ci          # 最新版本（deploy 分支）
git checkout v4.1.0 && npm ci   # 或指定版本；回退到旧版本同理，回到最新：git checkout deploy && git pull
npm start
```

`npm ci` 会先删除 `node_modules` 再重装；本机 OCR 用的 onnxruntime-node 在 Linux 上默认还会下载 CUDA（GPU）文件，有的网络下载不到，`npm ci` 就会失败并留下空的 `node_modules`（此时不要重启服务）。本项目只用 npm 包内自带的 CPU 版本，所以有两道设置跳过这一步：`package.json` 的 `allowScripts` 不运行依赖的安装脚本（onnxruntime-node、esbuild、fsevents 都不需要，较新的 npm 11 才支持）；较旧的 npm 不认 `allowScripts`，就靠仓库的 `.npmrc`（`onnxruntime-node-install=skip`）。较新的 npm 会对 `.npmrc` 这行提示“Unknown project config”，可忽略；若将来的 npm 不再支持该写法，改用 `ONNXRUNTIME_NODE_INSTALL=skip npm ci`。

`npm ci` 显示的漏洞数只应来自开发依赖；部署用 `npm ci --omit=dev` 时不安装它们。

重启会结束所有人的学校登录，进行中的任务记为“已中断”，请避开使用高峰。启动日志和每页底部显示当前版本号，据此确认更新成功。数据目录（任务、统计、打印标记）在版本之间通用。

## 财务知识问答

同一服务提供 `/Reim-QA`（见 [财务知识问答](qa-agent.md)），问答的访客会话与报销助手的会话分开，不占 `REIM_MAX_SESSIONS`。nginx 不需要改动：回答逐段输出（响应头 `X-Accel-Buffering: no`），`proxy_read_timeout 120s` 足够。需要的是：服务器能解析并访问学校 GenAI 网关 `genaiapi.shanghaitech.edu.cn`（在服务器上运行 `npm run qa:ping` 确认），`.env` 中填 `QA_LLM_*`（境内差旅单自动识别出差事由也用它；不填时只用本机规则），再在服务器上 `npm run qa:import` 导入工作簿（知识库在 `<OA_DATA_DIR>/qa`，不随代码更新）。

## 使用统计（管理员）

在 `.env` 中设置 `REIM_ADMIN_ACCOUNTS=工号`（可用逗号分隔多个）。用这个学校账号登录后，页面右上角出现“统计”，打开 `/admin`；其他账号看不到入口，直接访问统计接口也只会得到“接口不存在”。本机单用户模式不设置时，登录的本人即可查看。

| 内容 | 说明 |
| --- | --- |
| 现在 | 在线人数（最近 5 分钟有操作的浏览器）、其中已登录学校 OA 的、正在执行（用款申请单 / 差旅单）、排队中、会话总数；页面每 30 秒刷新 |
| 累计 | 服务用户数（登录过的不同学校账号）及其中发起过报销单的人数、处理报销单数、成功数（已提交 + 只保存成功）、成功率（不计已停止的）、登录次数、验证码次数、登录失败原因、在线峰值；按报销类型分列发起、已提交、已保存、待核对、失败、已停止 |
| 最近 30 天 | 每天的登录用户、登录次数、验证码、登录失败、在线峰值、发起、成功、失败 |

页面下方另有“财务知识问答”：提问与访客、有依据的回答比例、失败、好评率、平均回答时间、问题分类、最常引用的条目、最近 30 天，以及最近没有答上的问题和被评为“没用”的回答，说明见 [财务知识问答](qa-agent.md)“使用统计”。

统计保存在 `<OA_DATA_DIR>/stats/stats.json`（`0600`），服务重启后保留。用户以学校账号加随机密钥（`stats/salt`，不离开该目录）的摘要计数，文件中没有工号、姓名、单据号或金额。删除 `stats` 目录即清零。“待核对”是 OA 结果不明、需要人工核对的单据，不算成功。

## 失败记录（管理员）

境内差旅单、访问生劳务费、用款申请单执行失败、被用户停止、或提交后结果不明需在 OA 核对时，服务记下这次执行：

- **服务日志**一行，便于快速查看：`journalctl -u reimbursement-copilot | grep 报销失败记录`，例如 `报销失败记录 [境内差旅单] 失败 D209900000050 账号 900003（保存并提交）：已停止：……`。
- **完整记录**（原因和每一步）写入 `<OA_DATA_DIR>/logs/failures-年-月.jsonl`（每行一条 JSON，`0600`），每月一个文件，保留最近 6 个月。差旅单的执行进度只在内存中、服务重启即丢失，这里是事后查原因的唯一来源。
- **统计页** `/admin` 的“最近的失败记录”列出本月和上月最新的 30 条，点一行展开每一步。

记录含工号、单据号和金额（统计数据本身不含这些），只有管理员能在页面上看到；请像任务目录一样限制服务器账户与备份的访问，不需要时可直接删除 `logs` 目录。只保存成功、提交成功的不记录。

## 仍需注意

- **凭据经过服务器**：用户的学校密码经 https 到达本服务，用于登录后即丢弃，不写入磁盘；学校登录的 Cookie 只在内存中，用款申请单执行期间在任务目录中短暂保存（`0600`），执行结束即删除。部署前请确认学校信息化部门允许这种代为登录的方式。
- **服务器须能访问校园网**；所有用户的请求从同一 IP 发出，学校统一认证可能更频繁地要求验证码（页面会显示验证码）。
- **服务重启**：内存中的会话与学校登录全部结束，进行中的任务记为“已中断”，用户需重新登录并在 OA 中核对。
- **数据目录**：`OA_DATA_DIR` 下每个用户的任务记录含单据号、收款人和发票 PDF，请限制服务器账户与备份的访问。会话结束后任务记录仍保留在磁盘上，但无法再从页面查看；需要定期清理时按目录日期删除。
- **同一用户的多张单不能同时进行**：同一个学校登录的请求只能逐个发送（OA 对重叠请求回“登录超时”），所以一个人连续提交几张用款申请单时，它们排队依次填写和提交；不同用户之间互不等待。
- **本机 OCR 占用 CPU**：多人同时上传扫描件时由 `REIM_MAX_PARSES` 排队，按服务器核数调整。
- 本模式没有自己的账号体系：用户身份就是浏览器会话，登录的是各自的学校账号。需要单点登录或审计时，应在 nginx 前加学校的统一认证。
