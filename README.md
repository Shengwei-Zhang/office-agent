# office-agent

常驻本机的 Telegram 办公助手：在 Telegram 里发命令（或直接说人话）让机器人帮你查 Outlook 日程、看未读邮件、记待办，并每天自动推送「第二天日程」长图。真正干活（查日历/读邮件/写待办/生成长图）全部在本机执行。

## 功能与命令

| 命令 | 说明 |
|---|---|
| `/start` `/help` | 显示用法 |
| `/today` | 今天日程长图 |
| `/tomorrow` | 明天日程长图 |
| `/schedule [YYYY-MM-DD]` | 指定日期日程（默认明天） |
| `/inbox [n]` | 最近 n 封未读邮件（默认 10） |
| `/todo add <内容>` | 添加待办 |
| `/todo list` | 查看未完成待办 |
| `/todo done <id>` | 完成待办 |
| `/todo del <id>` | 删除待办 |
| `/log [n]` | 查看机器人日志（默认 20 行） |
| `/status` | 机器人进程状态 + 最近日志 |
| `/check` | 项目代码语法/导入检查 |
| `/restart` | 重启机器人 |
| `/fix <描述>` | AI 修复 bug（可附截图；后台应用，失败自动回滚） |
| `/rollback` | 回滚上一次修复 |
| `/pc <指令>` | 控制本机电脑（截图+视觉决策+鼠标键盘执行，最多 10 步） |
| `/dev <需求>` | 开发新功能（AI 写代码 + 部署 + 自动回滚；可新建 .py、可装依赖） |

每天 20:30（可配 `DAILY_TIME`）自动把「第二天日程」长图推到 `TELEGRAM_CHAT_ID`，失败每 15 分钟重试，当天只发一次。

配置 `DEEPSEEK_API_KEY` 后，也可以不发命令、直接说人话，比如「明天有什么安排」「看看未读邮件」「记个待办：周五交报告」「看看日志」「帮我修个 bug：日程图片里日期错了」。机器人会用 DeepSeek 把你的话解析成动作，然后在本机执行；模型只负责「听懂」，不替你干活。

模型路由：简单任务、看截图用 `deepseek-flash`（便宜、支持图像理解）；生成代码补丁这类难题用 `deepseek-v4-pro`。

## 省 token 配置

| 设置 | 默认 | 作用 |
|---|---|---|
| `DEEPSEEK_FLASH_REASONING` | `none` | flash 关闭思考模式，意图/闲聊/看图每次只花几个 token |
| `DEEPSEEK_PRO_REASONING` | `medium` | pro 保留中等强度思考，修 bug/写代码质量有保障 |
| `PC_SCREEN_WIDTH` | `1024` | 电脑控制截图最大像素宽，越小越省视觉 token |
| 自动文件筛选 | 开 | 修 bug/开发功能时先用 flash 挑相关文件，pro 只读相关部分（省 50%~80% 输入） |

每次模型调用的 token 用量会记到 `logs/token.log`，可用 `/log` 或直接 `tail logs/token.log` 看成本。

「修复 bug」是带兜底的：机器人用 pro 生成补丁后，交给独立的 `fixworker` 进程应用 → 语法/导入校验 → 重启验证，任何一步失败都会自动回滚到备份；就算机器人自己被打挂，worker 也能回滚（回滚入口 `/rollback` 或说「回滚上次修复」）。

「开发新功能」走同一条管道（`/dev` 或说「帮我开发一个功能：xxx」）：pro 写代码（可新建根目录 .py、可新增 pip 依赖并自动同步 requirements.txt）→ 后台部署 → 失败自动回滚。对话中想要机器人没有的功能时，直接说需求即可。

## 文件结构

- `bot.py` — 常驻 Telegram 机器人（长轮询 + 每日推送调度）
- `tg.py` — Telegram Bot API 客户端
- `outlook_graph.py` — Microsoft Graph 客户端（`login` 登录 / `day` 看某天 / `inbox` 看未读邮件）
- `schedule_card.py` — 日程长图生成与发送（`card_for` 供机器人复用）
- `nlp.py` — DeepSeek 自然语言意图识别（把人话解析成动作，不执行本机操作）
- `localops.py` — 机器人自维护：日志/状态/代码检查/重启 + 修复任务编排
- `fixworker.py` — 独立修复进程：应用补丁 → 校验 → 重启 → 失败自动回滚
- `pc.py` — 电脑控制：截图 → DeepSeek(flash 视觉) 决策 → cliclick 执行鼠标键盘
- `todo.py` — SQLite 待办存储（`state/todos.db`）
- `config.py` — 读取 `.env` 配置
- `install.sh` — 安装为 macOS launchd 用户代理（登录自启、崩溃自动重启）

## 首次安装

1. 用 [@BotFather](https://t.me/BotFather) 创建一个机器人，拿到 token；给机器人发一条 `/start`。
2. 复制 `.env.example` 为 `.env`，填好：

   ```bash
   cp .env.example .env
   # 编辑 .env：TELEGRAM_BOT_TOKEN、TELEGRAM_CHAT_ID（必填）
   ```

3. 登录微软账号（会弹出设备码，浏览器确认一次即可；令牌保存在本机 `state/outlook_token.json`）：

   ```bash
   .venv/bin/python outlook_graph.py login
   ```

4. 安装为登录自启并立即启动：

   ```bash
   ./install.sh
   ```

5. 到 Telegram 里给机器人发 `/help` 测试。

## 日常使用 / 维护

- 查看日志：`tail -f logs/launchd.out.log`（或 `logs/bot.log`）
- 重启机器人：`launchctl kickstart -k gui/$(id -u)/com.zhangsw.office-agent`
- 手动前台运行（调试用）：`.venv/bin/python bot.py`
- 卸载：`./install.sh uninstall`
- 微软令牌失效（报错提示 refresh/login）时，重新运行 `.venv/bin/python outlook_graph.py login` 即可。

## 电脑控制（/pc）权限

`/pc` 需要在本机授权一次（系统设置 → 隐私与安全性）：

1. **辅助功能**（Accessibility）：把 `.venv/bin/python`（真实路径
   `/Library/Developer/CommandLineTools/usr/bin/python3`）和 `/usr/local/bin/cliclick` 加进去并勾选，
   否则点击/输入无效；
2. **屏幕录制**（Screen Recording）：同样加上 python，否则截图只有壁纸、看不到窗口内容。

依赖：`brew install cliclick`（鼠标键盘）+ `pip install pyobjc-framework-Quartz`（屏幕逻辑分辨率，装进 `.venv`）。

## 依赖

Python 3.9+，`requests`、`Pillow`（`install.sh` 会自动建 `.venv` 并安装）。长图渲染依赖本机已安装的 Google Chrome。

## Secrets（.env）

| 名称 | 说明 |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Telegram 机器人令牌（必填） |
| `TELEGRAM_CHAT_ID` | 每日推送 & 默认允许发命令的 chat id（必填） |
| `TELEGRAM_ALLOWED_IDS` | 额外允许发命令的 id，逗号分隔（可选） |
| `DAILY_TIME` | 每日推送时间，`HH:MM`（默认 `20:30`） |
| `OUTLOOK_CALENDARS` | 读取的日历名，逗号分隔（默认 `日程安排`） |
| `OUTLOOK_TOKEN_FILE` | 令牌路径（默认 `state/outlook_token.json`） |
| `CHROME_BIN` | Chrome 可执行文件路径（默认 macOS 路径） |
| `DEEPSEEK_API_KEY` | 自然语言解析用的 DeepSeek API key（可选；不配则只能用 `/` 命令） |
| `DEEPSEEK_MODEL` | 简单任务/看图用模型（默认 `deepseek-flash`） |
| `DEEPSEEK_MODEL_HARD` | 难题（生成代码补丁）用模型（默认 `deepseek-v4-pro`） |
| `DEEPSEEK_FLASH_REASONING` | flash 思考强度（默认 `none`，省钱） |
| `DEEPSEEK_PRO_REASONING` | pro 思考强度（默认 `medium`） |
| `PC_SCREEN_WIDTH` | 电脑控制截图最大像素宽（默认 `1024`） |
| `DEEPSEEK_BASE_URL` | 接口地址（默认 `https://api.deepseek.com`） |
