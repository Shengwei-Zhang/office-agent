#!/usr/bin/env python3
"""Office MCP server —— Word/Excel/PowerPoint 的读取与生成。

传输：stdio（MCP 规范：换行分隔的 JSON-RPC 2.0 消息，一行为一条）。
依赖：python-docx / openpyxl / python-pptx（见 requirements.txt）。

安全设计（对应实施计划安全要求 #3/#5/#6/#7）：
- 所有路径必须位于 WORKSPACE 内（拒绝越界/../），写入默认不覆盖已有文件；
- 覆盖需显式 overwrite=true（相当于二次确认）；
- 每个工具参数与返回结构明确，返回统一为 JSON 对象 {"ok": true, ...} / {"ok": false, "error": ...}。
"""
import json
import os
import sys
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))          # mcp/office
PROJECT = os.path.dirname(os.path.dirname(HERE))           # 项目根目录
WORKSPACE = os.path.realpath(
    os.environ.get("OFFICE_WORKSPACE", os.path.join(PROJECT, "workspace")))
os.makedirs(WORKSPACE, exist_ok=True)

MAX_ROWS = 200


# ---------- 工具实现 ----------

def _safe_path(path):
    """路径必须在工作目录内。"""
    if not path:
        raise ValueError("缺少 path 参数")
    real = os.path.realpath(os.path.join(WORKSPACE, path))
    if real != WORKSPACE and not real.startswith(WORKSPACE + os.sep):
        raise ValueError(f"路径必须在工作目录内（{WORKSPACE}）")
    return real


def _no_overwrite(path):
    if os.path.exists(path):
        raise ValueError(f"文件已存在（写入需显式 overwrite=true）: {os.path.relpath(path, WORKSPACE)}")


def office_health():
    import docx
    import openpyxl
    import pptx
    return {
        "ok": True,
        "workspace": WORKSPACE,
        "python": sys.version.split()[0],
        "python-docx": getattr(docx, "__version__", "1.x"),
        "openpyxl": openpyxl.__version__,
        "python-pptx": pptx.__version__,
    }


def docx_create(path, paragraphs, title=None, overwrite=False):
    from docx import Document
    p = _safe_path(path)
    if not overwrite:
        _no_overwrite(p)
    paragraphs = [str(x) for x in (paragraphs or [])]
    d = Document()
    if title:
        d.add_heading(str(title), level=1)
    for t in paragraphs:
        d.add_paragraph(t)
    d.save(p)
    return {"ok": True, "path": os.path.relpath(p, WORKSPACE), "paragraphs": len(paragraphs)}


def docx_read(path):
    from docx import Document
    p = _safe_path(path)
    d = Document(p)
    return {"ok": True, "path": os.path.relpath(p, WORKSPACE),
            "paragraphs": [para.text for para in d.paragraphs]}


def xlsx_write(path, rows, sheet="Sheet1", overwrite=False):
    from openpyxl import Workbook, load_workbook
    p = _safe_path(path)
    if not overwrite:
        _no_overwrite(p)
    rows = [list(r) for r in (rows or [])]
    if os.path.exists(p):
        wb = load_workbook(p)
        ws = wb[sheet] if sheet in wb.sheetnames else wb.create_sheet(sheet)
    else:
        wb = Workbook()
        ws = wb.active
        ws.title = str(sheet)
    for r in rows:
        ws.append(r)
    wb.save(p)
    return {"ok": True, "path": os.path.relpath(p, WORKSPACE),
            "sheet": str(sheet), "rows": len(rows)}


def xlsx_read(path, sheet=None):
    from openpyxl import load_workbook
    p = _safe_path(path)
    wb = load_workbook(p, data_only=True)
    ws = wb[str(sheet)] if sheet else wb.active
    data = [[("" if c is None else str(c)) for c in row]
            for row in ws.iter_rows(values_only=True)]
    return {"ok": True, "path": os.path.relpath(p, WORKSPACE),
            "sheet": ws.title, "rows": data[:MAX_ROWS]}


def pptx_create(path, slides, overwrite=False):
    from pptx import Presentation
    from pptx.util import Inches
    p = _safe_path(path)
    if not overwrite:
        _no_overwrite(p)
    prs = Presentation()
    for s in (slides or []):
        slide = prs.slides.add_slide(prs.slide_layouts[1])  # 标题+内容版式
        slide.shapes.title.text = str(s.get("title", ""))
        body = slide.placeholders[1].text_frame
        body.text = "\n".join(str(b) for b in (s.get("bullets") or []))
    prs.save(p)
    return {"ok": True, "path": os.path.relpath(p, WORKSPACE), "slides": len(slides or [])}


def pptx_read(path):
    from pptx import Presentation
    p = _safe_path(path)
    prs = Presentation(p)
    out = []
    for i, s in enumerate(prs.slides, 1):
        texts = [sh.text_frame.text for sh in s.shapes if sh.has_text_frame]
        out.append({"index": i, "texts": texts})
    return {"ok": True, "path": os.path.relpath(p, WORKSPACE), "slides": out}


# ---------- MCP 协议 ----------

TOOLS = {
    "office_health": {
        "description": "检查 Office 库与工作目录状态",
        "schema": {"type": "object", "properties": {}},
    },
    "docx_create": {
        "description": "在 WORKSPACE 内创建 Word 文档（已存在时需 overwrite=true）",
        "schema": {"type": "object", "required": ["path", "paragraphs"],
                   "properties": {"path": {"type": "string"},
                                  "paragraphs": {"type": "array", "items": {"type": "string"}},
                                  "title": {"type": "string"},
                                  "overwrite": {"type": "boolean"}}},
    },
    "docx_read": {
        "description": "读取 WORKSPACE 内 Word 文档的段落文本",
        "schema": {"type": "object", "required": ["path"],
                   "properties": {"path": {"type": "string"}}},
    },
    "xlsx_write": {
        "description": "在 WORKSPACE 内创建/追加 Excel 工作表（已存在时需 overwrite=true）",
        "schema": {"type": "object", "required": ["path", "rows"],
                   "properties": {"path": {"type": "string"},
                                  "rows": {"type": "array", "items": {"type": "array"}},
                                  "sheet": {"type": "string"},
                                  "overwrite": {"type": "boolean"}}},
    },
    "xlsx_read": {
        "description": "读取 WORKSPACE 内 Excel 工作表（最多 200 行）",
        "schema": {"type": "object", "required": ["path"],
                   "properties": {"path": {"type": "string"}, "sheet": {"type": "string"}}},
    },
    "pptx_create": {
        "description": "在 WORKSPACE 内创建 PowerPoint（标题+要点版式，已存在时需 overwrite=true）",
        "schema": {"type": "object", "required": ["path", "slides"],
                   "properties": {"path": {"type": "string"},
                                  "slides": {"type": "array",
                                             "items": {"type": "object",
                                                       "properties": {"title": {"type": "string"},
                                                                      "bullets": {"type": "array", "items": {"type": "string"}}}}},
                                  "overwrite": {"type": "boolean"}}},
    },
    "pptx_read": {
        "description": "读取 WORKSPACE 内 PowerPoint 的幻灯片文本",
        "schema": {"type": "object", "required": ["path"],
                   "properties": {"path": {"type": "string"}}},
    },
}


def _result(obj):
    return {"content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False)}],
            "isError": not obj.get("ok", False)}


def handle_call(name, args):
    args = args or {}
    try:
        if name == "office_health":
            return _result(office_health())
        if name == "docx_create":
            return _result(docx_create(args["path"], args.get("paragraphs"),
                                       args.get("title"), bool(args.get("overwrite"))))
        if name == "docx_read":
            return _result(docx_read(args["path"]))
        if name == "xlsx_write":
            return _result(xlsx_write(args["path"], args.get("rows"), args.get("sheet", "Sheet1"),
                                      bool(args.get("overwrite"))))
        if name == "xlsx_read":
            return _result(xlsx_read(args["path"], args.get("sheet")))
        if name == "pptx_create":
            return _result(pptx_create(args["path"], args.get("slides"),
                                       bool(args.get("overwrite"))))
        if name == "pptx_read":
            return _result(pptx_read(args["path"]))
        return _result({"ok": False, "error": f"未知工具: {name}"})
    except KeyError as e:
        return _result({"ok": False, "error": f"缺少参数: {e}"})
    except (ValueError, OSError) as e:
        return _result({"ok": False, "error": str(e)})
    except Exception:
        return _result({"ok": False, "error": traceback.format_exc()[-500:]})


def _reply(msg_id, result=None, error=None):
    out = {"jsonrpc": "2.0", "id": msg_id}
    if error is not None:
        out["error"] = error
    else:
        out["result"] = result
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        method = msg.get("method", "")
        mid = msg.get("id")
        if method == "initialize":
            _reply(mid, {"protocolVersion": "2024-11-05",
                         "capabilities": {"tools": {}},
                         "serverInfo": {"name": "office", "version": "1.0.0"}})
        elif method == "ping":
            _reply(mid, {})
        elif method == "tools/list":
            _reply(mid, {"tools": [
                {"name": n, "description": t["description"], "inputSchema": t["schema"]}
                for n, t in TOOLS.items()]})
        elif method == "tools/call":
            params = msg.get("params") or {}
            _reply(mid, handle_call(params.get("name", ""), params.get("arguments")))
        # notifications（无 id）不回复：initialized、notifications/cancelled 等


if __name__ == "__main__":
    main()
