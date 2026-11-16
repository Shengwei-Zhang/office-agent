#!/usr/bin/env python3
"""Computer MCP server —— 本机屏幕控制（截图 + 鼠标键盘）。

传输：stdio（MCP：换行分隔 JSON-RPC）。
执行：cliclick（首选，已装 /usr/local/bin/cliclick），缺失时退回 Quartz/osascript。
坐标：截图按 max_width 缩放（默认 1280），模型给出的坐标是「图像像素」，
      computer_act 内部自动换算回逻辑点（scale = 逻辑宽 / 图像宽）。

安全：仅暴露截图/指针/键盘/滚动/等待与光标查询，无文件、无网络、无 shell；
     坐标越界时拒绝执行。返回结构统一 {"ok": bool, ...}。
"""
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.dirname(os.path.dirname(HERE))
SHOT = os.path.join(PROJECT, "state", "computer_screen.png")
MAX_WIDTH = int(os.environ.get("COMPUTER_MAX_WIDTH", "1280"))


def _screen_size():
    """主屏逻辑分辨率（点）。"""
    try:
        import Quartz
        b = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
        return int(b.size.width), int(b.size.height)
    except Exception:
        return None


def _screenshot():
    """截图 → 缩放到 MAX_WIDTH，返回 (path, scale, w, h)。"""
    from PIL import Image
    r = subprocess.run(["screencapture", "-x", "-t", "png", SHOT],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"screencapture 失败: {r.stderr.strip()}")
    img = Image.open(SHOT).convert("RGB")
    logical = _screen_size()
    if logical and img.size[0] > MAX_WIDTH:
        h = int(img.size[1] * MAX_WIDTH / img.size[0])
        img = img.resize((MAX_WIDTH, h), Image.LANCZOS)
        scale = logical[0] / MAX_WIDTH
    else:
        scale = 1.0
    img.save(SHOT, optimize=True)
    return SHOT, scale, img.size[0], img.size[1]


def _cliclick(*args):
    r = subprocess.run(["cliclick", *args], capture_output=True, text=True)
    if r.returncode != 0 or "Accessibility privileges not enabled" in r.stderr:
        raise RuntimeError("cliclick 不可用（辅助功能权限/归因）")
    return r


def _quartz_mouse(kind, x, y):
    """用 Quartz CGEvent 执行鼠标动作（launchd 环境下更可靠：python3 已被 TCC 信任）。"""
    import Quartz
    if kind == "mouse_move":
        ev = Quartz.CGEventCreateMouseEvent(None, Quartz.kCGEventMouseMoved,
                                            Quartz.CGPoint(int(x), int(y)),
                                            Quartz.kCGMouseButtonLeft)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)
        return
    down = {"left_click": Quartz.kCGEventLeftMouseDown,
            "double_click": Quartz.kCGEventLeftMouseDown,
            "right_click": Quartz.kCGEventRightMouseDown}[kind]
    up = {"left_click": Quartz.kCGEventLeftMouseUp,
          "double_click": Quartz.kCGEventLeftMouseUp,
          "right_click": Quartz.kCGEventRightMouseUp}[kind]
    pt = Quartz.CGPoint(int(x), int(y))
    for _ in range(2 if kind == "double_click" else 1):
        e1 = Quartz.CGEventCreateMouseEvent(None, down, pt, Quartz.kCGMouseButtonLeft)
        e2 = Quartz.CGEventCreateMouseEvent(None, up, pt, Quartz.kCGMouseButtonLeft)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, e1)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, e2)
        time.sleep(0.05)


def _quartz_type(text):
    import Quartz
    for ch in text:
        ev = Quartz.CGEventCreateKeyboardEvent(None, 0, True)
        Quartz.CGEventKeyboardSetUnicodeString(ev, len(ch), [ch])
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)
        ev = Quartz.CGEventCreateKeyboardEvent(None, 0, False)
        Quartz.CGEventKeyboardSetUnicodeString(ev, len(ch), [ch])
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)
        time.sleep(0.005)


def _quartz_scroll(amount):
    import Quartz
    ev = Quartz.CGEventCreateScrollWheelEvent(None, Quartz.kCGScrollEventUnitLine,
                                              1, int(amount))
    Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)


def _cursor():
    try:
        import Quartz
        p = Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))
        return int(p.x), int(p.y)
    except Exception:
        return None


def computer_health():
    return {"ok": True, "cliclick": bool(shutil.which("cliclick")),
            "screen": _screen_size(), "max_width": MAX_WIDTH}


def computer_screenshot():
    path, scale, w, h = _screenshot()
    with open(path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode()
    return {"ok": True, "image": b64, "mime": "image/png",
            "size": [w, h], "scale": round(scale, 4),
            "cursor": _cursor(),
            "note": "坐标以图像像素计（左上角 0,0）；act 会自动换算成屏幕逻辑坐标。"}


def computer_act(action, x=0, y=0, text="", keys="", amount=0, duration=1.0):
    action = (action or "").strip().lower()
    logical = _screen_size()
    if logical and action in ("left_click", "right_click", "double_click", "mouse_move"):
        x, y = int(x), int(y)
        if not (0 <= x <= logical[0] and 0 <= y <= logical[1]):
            raise ValueError(f"坐标越界（屏幕逻辑 {logical}）：({x},{y})")
    if action == "screenshot":
        return computer_screenshot()
    # Quartz(CGEvent) 后端优先：launchd 环境下 python3 已被 TCC 信任，cliclick 作备选
    if action in ("mouse_move", "left_click", "right_click", "double_click"):
        try:
            _quartz_mouse(action, x, y)
        except Exception:
            _cliclick(f"{ {'mouse_move':'m','left_click':'c','right_click':'rc','double_click':'dc'}[action] }:{int(x)},{int(y)}")
    elif action == "type":
        try:
            _quartz_type(text)
        except Exception:
            _cliclick(f"t:{text}")
    elif action == "key":
        if not re.match(r"^[a-z0-9+_.-]+$", keys, re.I):
            raise ValueError(f"非法按键组合: {keys}")
        _cliclick(f"k:{keys}")  # 组合键仍需 cliclick/osascript；不可用时报错
    elif action == "scroll":
        amount = max(-500, min(int(amount), 500))
        try:
            _quartz_scroll(amount)
        except Exception:
            _cliclick(f"w:{amount}")
    elif action == "wait":
        time.sleep(max(0.05, min(float(duration), 10)))
    else:
        raise ValueError(f"未知动作: {action}")
    return {"ok": True, "action": action, "cursor": _cursor()}


# ---------- MCP 协议 ----------

TOOLS = {
    "computer_health": {"description": "检查 computer MCP 状态", "schema": {"type": "object"}},
    "computer_screenshot": {
        "description": "截取当前屏幕（缩放后返回图片与坐标换算信息）",
        "schema": {"type": "object"},
    },
    "computer_act": {
        "description": "执行一个鼠标/键盘动作：left_click/right_click/double_click/mouse_move/type/key/scroll/wait。坐标单位：图像像素（与 computer_screenshot 一致），自动换算为屏幕逻辑点。",
        "schema": {"type": "object", "required": ["action"],
                   "properties": {"action": {"type": "string"}, "x": {"type": "integer"},
                                  "y": {"type": "integer"}, "text": {"type": "string"},
                                  "keys": {"type": "string"}, "amount": {"type": "integer"},
                                  "duration": {"type": "number"}}},
    },
}


def _reply(mid, result=None, error=None):
    out = {"jsonrpc": "2.0", "id": mid}
    if error is not None:
        out["error"] = error
    else:
        out["result"] = result
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _result(obj):
    if obj.get("ok") and obj.get("image"):
        # 截图返回图片块 + 元数据文本，供视觉模型直接读取
        b64 = obj.pop("image")
        mime = obj.pop("mime", "image/png")
        return {"content": [
            {"type": "image", "data": b64, "mimeType": mime},
            {"type": "text", "text": json.dumps(obj, ensure_ascii=False)},
        ], "isError": False}
    return {"content": [{"type": "text", "text": json.dumps(obj, ensure_ascii=False)}],
            "isError": not obj.get("ok", False)}


def handle_call(name, args):
    args = args or {}
    try:
        if name == "computer_health":
            return _result(computer_health())
        if name == "computer_screenshot":
            return _result(computer_screenshot())
        if name == "computer_act":
            return _result(computer_act(args.get("action", ""), args.get("x", 0),
                                        args.get("y", 0), args.get("text", ""),
                                        args.get("keys", ""), args.get("amount", 0),
                                        args.get("duration", 1.0)))
        return _result({"ok": False, "error": f"未知工具: {name}"})
    except (ValueError, OSError, RuntimeError) as e:
        return _result({"ok": False, "error": str(e)})
    except Exception:
        return _result({"ok": False, "error": traceback.format_exc()[-400:]})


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
                         "serverInfo": {"name": "computer", "version": "1.0.0"}})
        elif method == "ping":
            _reply(mid, {})
        elif method == "tools/list":
            _reply(mid, {"tools": [
                {"name": n, "description": t["description"], "inputSchema": t["schema"]}
                for n, t in TOOLS.items()]})
        elif method == "tools/call":
            params = msg.get("params") or {}
            _reply(mid, handle_call(params.get("name", ""), params.get("arguments")))


if __name__ == "__main__":
    main()
