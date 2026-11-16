# Phase 4 验收记录（2026-11-16）

> 目标：Office MCP——Word/Excel/PowerPoint 的读取与生成。
> 验收标准：MCP 工具实际读写 workspace/ 下文档；安全防护（路径越界、覆盖保护）生效；Agent 端到端真实调用。

## 1. 实现

- `mcp/office/office_mcp.py`：stdio JSON-RPC MCP 服务器（零额外协议依赖），7 个工具：
  `office_health / docx_create / docx_read / xlsx_write / xlsx_read / pptx_create / pptx_read`
- `mcp/office/requirements.txt`：python-docx 1.2.0 / openpyxl 3.1.5 / python-pptx 1.0.2（装于项目 .venv）
- `scripts/mcp-office.sh`：stdio 包装脚本（供 openclaw mcp --command 使用）
- 注册：`openclaw mcp add office --command scripts/mcp-office.sh --cwd 项目根
  --env OFFICE_WORKSPACE=…/workspace --timeout 60`（写入 ~/.openclaw/openclaw.json）

## 2. 安全防护实测（真实输出）

```
越界:     {'ok': False, 'error': '路径必须在工作目录内（…/workspace）'}
读 .env:  {'ok': False, 'error': '路径必须在工作目录内（…/workspace）'}
覆盖保护: {'ok': False, 'error': '文件已存在（写入需显式 overwrite=true）: test_scores.xlsx'}
```

## 3. 工具功能实测（真实输出）

```
docx 创建: {'ok': True, 'path': 'phase4_demo.docx', 'paragraphs': 2}
docx 读回: {'ok': True, 'paragraphs': ['Phase4 演示', '这是第一阶段办公文档。', '第二段。']}
pptx 创建: {'ok': True, 'path': 'phase4_demo.pptx', 'slides': 1}
pptx 读回: {'ok': True, 'slides': [{'index': 1, 'texts': ['周报', '完成 Phase 4\nOffice MCP 可用']}]}
health:   {'ok': True, 'workspace': '…/workspace', 'python': '3.9.6',
           'python-docx': '1.2.0', 'openpyxl': '3.1.5', 'python-pptx': '1.0.2'}
```

## 4. Agent 端到端实测（经 Gateway HTTP `/v1/chat/completions`，模型 deepseek-v4-flash）

请求：「请使用 office 工具在 workspace 目录创建 test_scores.xlsx（表头 姓名/分数，张三 95、李四 88），读回并汇报。」

Agent 真实回复（节选）：

```
文件已创建并读回验证完毕。
**test_scores.xlsx**（工作区根目录，工作表 Sheet1，共 3 行）
| 姓名 | 分数 |
| 张三 | 95  |
| 李四 | 88  |
读取工具返回的原始内容：[["姓名","分数"],["张三","95"],["李四","88"]] …
```

usage: prompt_tokens=118518（cached 100736）, completion_tokens=1317

## 5. 过程问题与修复

- `--command` 不接受带空格的参数串（spawn ENOENT）→ 改用包装脚本 `scripts/mcp-office.sh`。
- `openclaw mcp add` 要求离线独占状态 → 短暂 bootout Gateway 后注册，再 bootstrap 恢复。
- 服务器内 `PROJECT` 路径只回退一层（默认 WORKSPACE 错为 mcp/workspace）→ 修复为回退两层；OpenClaw 侧因显式传 OFFICE_WORKSPACE 未受影响。

## 6. 遗留

- [ ] Gateway 服务配置建议：改用系统 Node（避免 nvm 升级破坏），属运维优化，后续 Phase 8 处理。
