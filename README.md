# office-agent

每天把 Outlook「日程安排」日历中第二天的日程渲染成长图，发送到 Telegram 群。

- `outlook_graph.py` — Microsoft Graph 日历客户端（`login` 登录 / `day` 查看某天）
- `schedule_card.py` — 生成长图，`--send` 发送到 Telegram
- `.github/workflows/daily-schedule.yml` — 每天 20:30（北京时间）运行，21:15 补发；同一天只发一次
- `state/token.enc` — 加密的微软令牌（每次运行自动更新），`state/last_sent.txt` — 最后发送的日期

## Secrets
| 名称 | 说明 |
|---|---|
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Telegram 机器人与群 |
| `MS_TOKEN_SEED` | 初始微软令牌（本机 `~/.config/outlook_graph/token.json` 内容），仅在 `state/token.enc` 不存在时使用 |
| `TOKEN_KEY` | 加密 `state/token.enc` 的密码 |

## 令牌失效时
本机运行 `python3 outlook_graph.py login`，然后：
```bash
gh secret set MS_TOKEN_SEED < ~/.config/outlook_graph/token.json
git rm state/token.enc && git commit -m "reset token" && git push
```
