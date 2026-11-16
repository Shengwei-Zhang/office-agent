---
name: office-docs
description: 用 office MCP 工具生成/读取 Word、Excel、PPT 的标准流程与安全边界。
---

# Office 文档工作流

- 生成文档：`docx_create` / `xlsx_write` / `pptx_create`（MCP office）。
- 读取文档：`docx_read` / `xlsx_read` / `pptx_read`。

规则：

1. 所有路径必须在 workspace/ 内（相对路径即可，服务器强制校验）。
2. 目标文件已存在时先读回来给用户看，**覆盖前必须获得用户明确同意**，
   并传 `overwrite=true`。
3. 生成后复述文件路径与内容要点；用 `{baseDir}` 之外的绝对路径会被服务器拒绝。
4. 不确定格式时先问用户：文件名、表头/段落/幻灯片要点。
