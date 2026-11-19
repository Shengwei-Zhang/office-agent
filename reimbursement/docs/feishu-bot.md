# 飞书报销申请：境内差旅

**开发分工：所有代码改动、脚本执行和建表操作，统一由本项目 Codex 会话 GPT-6.2-Astra 完成。OpenClaw 助手只做只读查看与转发，不执行脚本、不建表或改表。**

## 2026-11-19 晚：企业表单现状

多维表格「境内差旅报销收集」及表单视图「境内差旅报销申请」已建成。本节记录线上收集入口，不代表表单提交后的预审、审核卡片和真实 OA 提交已经端到端验收。

### 哪个应用在调用飞书

| 应用身份 | 职责 | 当晚权限 |
|---|---|---|
| 企业报销机器人 `cli_aa743ad02478dbf8` | 由企业报销服务通过长连接接收消息；以此应用身份管理企业报销表单 | 已开通 44 个 scope，包括 `bitable:app` 和 `base:app:create` |
| 个人 OpenClaw 应用 `cli_aa70635389b99d03` | OpenClaw 内置 `feishu_bitable` 插件使用此应用，不使用企业机器人凭证 | 仍缺多维表格权限及 `calendar:calendar`；调用相应的多维表格或日历 API 会返回 `99991672` |

两套应用权限不互通。排查 `99991672` 时先核对发起调用的 App ID；个人插件报错不能用来判断企业表单不存在，也不应据此重新建表。

### 线上资源与字段

本机状态文件：`reimbursement/.enterprise/travel-form.json`。

| 资源 | 名称 | 标识 |
|---|---|---|
| 多维表格 | 境内差旅报销收集 | `app_token = QCe7bKZ06agfpDs52Rkc5Snjnjh` |
| 业务数据表 | 申请提交 | `table_id = tbl0Oe4NtnIYEwN5` |
| 表单视图 | 境内差旅报销申请 | `view_id = vewbK3dtWC`（本机记录为 `form_id`） |
| 默认空表 | 数据表 | `table_id = tblGxj5MvJWIfLjn`；保留空表作为对照，不写入数据。若需删除，须人工在飞书网页端操作，脚本不做删除。 |

申请人填写入口（`shared_url`）：[境内差旅报销申请](https://bcnoosjwef99.feishu.cn/share/base/shrcnXlESq0ScYnP7g6KR7ZMELc)。这是填写链接，不是后台数据表链接。

| 顺序 | 线上字段 | 填写规则 |
|---|---|---|
| 1 | 申请号 | 必填 |
| 2 | 报销事由 | 必填 |
| 3 | 出差人姓名 | 必填 |
| 4 | 出差人学号 | 必填 |
| 5 | 收款人 | 非必填；留空默认同第一位出差人 |
| 6 | 情况说明 | 非必填 |
| 7 | 票据附件 | 非必填；附件字段（`type = 17`） |

### 建表脚本

[`setup-travel-form.cjs`](../scripts/setup-travel-form.cjs) 按本机状态文件中的 `app_token`、`table_id`、`form_id` 逐级跳过已完成的创建步骤。三项齐全时不重复创建，只核对并设置表单字段与分享，回读填写链接；成功后打印「境内差旅表单已就绪」。

脚本使用上表的七字段定义。在更新任何表单问题前，它会先按名称核对全部七个字段；缺少字段时报告字段名并停止，不会只更新前几个字段。重复运行不会向数据表写入报销记录。

### 多人填报的实测限制

11 月 19 日对当前飞书原生表单的实测结果：不支持按条件显隐字段、不支持内嵌子表格，也不支持让填写人动态增行。`SingleLink` 关联字段只能选择已有记录，不能在填表时新增一行出差人。

多人填报方案尚未选定：

- **预置 N 组重复字段**：一次提交，人数有上限，未用的字段组仍会显示。
- **主表加子表，两次提交**：先登记申请，再用申请号关联出差人明细；需要核对两次提交是否齐全。
- **改回对话式收集**：由企业报销机器人逐人收集，不依赖表单动态增行。

## 历史方案：OpenClaw 技能与独立审核机器人

以下架构、权限表和安装步骤保留供维护旧部署参考。它们描述的是早期由 OpenClaw 技能发起申请的方案，不是上述企业表单的部署步骤，也不改变当前开发分工。

同事在飞书里把**境内差旅**的票据、报销事由、出差人和收款人交给机器人；审核人（报销助手的部署者本人）在飞书审核卡片上选经费和预算科目，批准后由报销助手用本机的学校账号经 OA 接口填写、保存或提交流转；同事随时可以在飞书里查询进度。第一版只做境内差旅单。

### 组成

```
同事（飞书私聊“报销助手”机器人）
   │  票据附件、事由、出差人、收款人、查询
   ▼
OpenClaw（模型：DeepSeek 官方 API）── 运行 skills/reim（SKILL.md + scripts/reim.mjs）
   │  /api/bot/（本机，Bearer 令牌；不能写 OA）
   ▼
报销助手服务（单人模式，同一台电脑）
   ├─ 票据解析：本机规则 + OCR（出差事由可用学校 GenAI 网关）
   ├─ 申请与台账：data/requests/<申请号>/（申请内容 + 票据原件）
   └─ 审核机器人（飞书长连接，不需要公网地址）
          │  审核卡片只发给 FEISHU_REVIEWER_OPEN_ID
          ▼
审核人（飞书）：开始审核 → 选经费 → 选预算科目 → 批准并提交流转 / 只保存 / 退回
          │  只有飞书确认的点击人 = 审核人 才会执行
          ▼
学校 OA（.env 中的 OA_USERNAME / OA_PASSWORD，接口方式，与网页版同一套填写和提交核对）
```

两个飞书应用分工不同：**报销助手**（给同事用，由 OpenClaw 连接）只能准备申请和查询；**报销审核**（只对审核人可见，由报销助手服务连接）收发审核卡片。审核卡片按钮的回调直接到报销助手服务，不经过 OpenClaw 和 DeepSeek。

## 谁能做什么

| 操作 | 同事（经 OpenClaw） | 审核人（飞书审核卡片） |
|---|---|---|
| 新建申请、上传票据、填写事由/出差人/收款人 | ✓（只能是自己的申请） | — |
| 提交审核、撤回、撤销 | ✓ | — |
| 查询自己申请的状态和 OA 单号 | ✓ | — |
| 登录学校 OA（验证码） | — | ✓ |
| 选经费、预算科目；保存或提交到 OA；退回 | — | ✓ |

- `/api/bot/` 只接受本机访问并要求 `REIM_BOT_TOKEN`；其中**没有任何写 OA 的接口**，无论聊天中怎么要求，DeepSeek 都不能让 OA 发生变化。
- 审核卡片的每个按钮带申请号和内容指纹：申请人修改、撤回或撤销后，旧卡片的按钮不再起作用；办理过的申请不会被再办一次。卡片上的申请内容以纯文本显示，申请人填写的文字不会变成链接或按钮。
- 收款人只填姓名和学号/工号，OA 打到学校登记的个人银行卡；整个流程不收集银行卡号。
- **申请人身份**由 OpenClaw 传入（发消息者的飞书 open_id，见 SKILL.md）。这依赖模型按要求传参：如果有人诱导模型换成别人的 ID，最多看到别人申请的状态和内容，仍然不能写 OA。对此要求更严时，用 OpenClaw 的 Feishu 动态 agent（每人一个 agent，`{userId}` 模板）把 ID 固定在各人的环境中。
- **发给 DeepSeek 的内容**：客户端输出的汇总（行程、金额、出差人和收款人的姓名与学号/工号、事由、文件名）。票据原件、会议通知正文、OA 账号密码和 Cookie 不经过 DeepSeek。同事在聊天中发的文字本身也会发给 DeepSeek。

## 在部署电脑上安装

以下以 macOS 为例（闲置的 MacBook 即可）；电脑须能访问学校 OA（校园网有线最好）和外网（飞书、DeepSeek）。

### 1. 报销助手服务

```bash
git clone <仓库地址> reimbursement-copilot && cd reimbursement-copilot
git checkout reim-skill          # 合并到 dev/main 后改用对应分支
npm ci && npm run build
cp .env.example .env && chmod 600 .env
```

`.env` 至少设置（保持 `REIM_DEPLOYMENT=local`，飞书报销申请只能在单人模式下运行）：

```bash
OA_LIVE_ENABLED=true
OA_USERNAME=<审核人的学号/工号>
OA_PASSWORD=<密码>
REIM_BOT_TOKEN=<openssl rand -hex 32 生成>
FEISHU_APP_ID=cli_xxx
FEISHU_APP_SECRET=xxx
FEISHU_REVIEWER_OPEN_ID=ou_xxx
# 可选：学校 GenAI 网关，用于出差事由识别和财务知识问答
QA_LLM_CHAT_URL=… QA_LLM_API_KEY=… QA_LLM_MODEL=…
```

启动后控制台应显示“飞书报销申请：机器人接口已开启”和“飞书审核机器人：已连接飞书长连接”。网页版仍按启动时打印的地址可用（与机器人共用同一个学校登录）。

**常驻运行**（launchd，开机自动启动、退出自动重启）：`~/Library/LaunchAgents/edu.reim.copilot.plist`

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>edu.reim.copilot</string>
  <key>WorkingDirectory</key><string>/path/to/reimbursement-copilot</string>
  <key>ProgramArguments</key><array><string>/usr/local/bin/node</string><string>dist/server/main.js</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/path/to/reimbursement-copilot/data/logs/service.log</string>
  <key>StandardErrorPath</key><string>/path/to/reimbursement-copilot/data/logs/service.log</string>
</dict></plist>
```

`launchctl load ~/Library/LaunchAgents/edu.reim.copilot.plist`；`/path/to/reimbursement-copilot` 换成仓库的实际位置，`node` 路径以 `which node` 为准。再设置不休眠、断电恢复后自动开机：`sudo pmset -a sleep 0 disksleep 0 autorestart 1`，并打开 FileVault（票据和申请保存在 `data/requests/`）。

### 2. 飞书“报销审核”应用（审核人用）

在[飞书开放平台](https://open.feishu.cn/app)创建**企业自建应用**：

1. **添加应用能力**：机器人。
2. **权限管理**：以应用身份发消息（`im:message:send_as_bot`）、获取与上传图片或文件资源（`im:resource`，验证码图片用）、读取用户发给机器人的单聊消息（`im:message.p2p_msg:readonly`）；查询 open_id 时还需要获取用户 ID（`contact:user.id:readonly`）。
3. **事件与回调**：订阅方式选“使用长连接接收事件”，添加事件 `im.message.receive_v1`；回调配置同样选长连接，添加 `card.action.trigger`（卡片回传交互）。先启动报销助手服务，长连接建立后才能保存。
4. **可用范围**：只选审核人自己。发布版本（企业可能需要管理员审批）。
5. **审核人 open_id**：open_id 每个应用不同，须用本应用查询：开放平台 API 调试台选择本应用，调用“通过手机号或邮箱获取用户 ID”（`contact/v3/users/batch_get_id`，`user_id_type=open_id`），得到 `ou_…` 填入 `FEISHU_REVIEWER_OPEN_ID`。
6. App ID、App Secret 填入 `.env`，重启服务。

在飞书中给“报销审核”发“登录”，收到验证码卡片（如需要）并完成后即可审核；发“待审”会重新发送所有待审核申请的卡片。

### 3. OpenClaw 与“报销助手”应用（同事用）

1. 按 OpenClaw 文档安装，模型提供方配置 DeepSeek 官方 API。
2. 另建一个飞书企业自建应用“报销助手”（机器人，可用范围为允许报销的同事），按 [OpenClaw Feishu 渠道文档](https://docs.openclaw.ai/channels/feishu/configuration-reference) 接入；`dmPolicy` 用 `allowlist`，`allowFrom` 列出允许使用的同事 open_id（[访问控制](https://docs.openclaw.ai/channels/feishu/access-control)）。不要把机器人拉进群。
3. 安装技能：`ln -s "$PWD/skills/reim" ~/.openclaw/workspace/skills/reim`（随仓库更新）。
4. 给技能提供令牌：在 OpenClaw 配置中为 `reim` 设置环境变量 `REIM_BOT_TOKEN`（与 `.env` 相同；写法见 [Skills 配置](https://docs.openclaw.ai/tools/skills-config)）。报销助手服务不在默认端口时再设 `REIM_URL`。
5. `openclaw skills list --eligible` 应列出 `reim`。

## 使用

**同事**：私聊“报销助手”说“报销差旅”，按提示发票据附件、说明事由、出差人（姓名、学号/工号、教工或学生）和收款人（姓名、学号/工号，多人时写金额），确认汇总后提交审核。之后问“我的报销到哪了”即可查询；被退回时机器人会说明原因，补齐后重新提交。

**审核人**：收到“待审核”卡片后：

1. 点“开始审核”：登录学校 OA（需要时先完成验证码卡片），列出经费（被授权的项目、我负责的项目）。
2. 选经费，点“下一步”：读取该经费的预算科目（自动选中含“差旅”的科目）、携程借款单和预付借款单，卡片说明哪些携程订单会冲账、哪些不在该经费下。
3. 点“批准并提交流转”或“只保存到 OA”：卡片显示“办理中”，结束后显示 OA 单号和结果；失败时显示原因，申请人可修改后重新提交。
4. 不合适就填写原因点“退回给申请人”。

复杂情况（改签/退票费、多行经费明细、银行汇款收款）在卡片中会提示，请用网页版办理。

## 数据与排查

- 申请：`data/requests/<申请号>/request.json`（含状态历史），票据原件在同目录 `files/`，目录 0700、文件 0600。办完的申请可定期归档或删除。
- 办理过程与失败记录同网页版：`data/logs/failures-YYYY-MM.jsonl`。
- 同事提交审核时提示“审核机器人未配置”：检查 `FEISHU_*` 三项并重启服务。
- 点卡片提示“只有审核人可以操作”：`FEISHU_REVIEWER_OPEN_ID` 不是“报销审核”应用下你的 open_id（open_id 每个应用不同）。
- 客户端提示“连不上报销助手服务”：服务未启动，或 OpenClaw 与服务不在同一台电脑（第一版要求在同一台）。
- 学校登录失效（服务重启、长时间未用）时，办理中途会把申请放回“待审核”并发出验证码卡片；完成验证码后给“报销审核”发“待审”取回新的审核卡片。

## 第一版的限制

- 只有境内差旅单；经费明细一行（整单记到所选预算科目）；收款方式只有个人银行卡。
- 携程订单的退改签费用不计入，卡片提示后请用网页版办理；读不出票价的改签机票按携程借款单未清余额计。
- 同事不会收到主动推送，状态需要询问机器人查询。
- 经费下拉最多列 100 个。
