#!/bin/bash
# Outlook MCP stdio 服务包装脚本（供 openclaw mcp add --command 使用）
exec /Users/zhangsw/office-agent/.venv/bin/python \
     /Users/zhangsw/office-agent/mcp/outlook/outlook_mcp.py "$@"
