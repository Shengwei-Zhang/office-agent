"""电脑控制：截图 → DeepSeek(flash 视觉) 决策 → 执行鼠标/键盘操作 → 循环，直到完成。

底层动作优先用 cliclick（已 brew 安装），缺失时退回 Quartz(CGEvent)/osascript。
坐标统一使用「逻辑点」：截图会被缩放成逻辑分辨率再给模型看，
因此模型输出的像素坐标 = cliclick 的逻辑坐标，无需换算。

权限要求（需用户在系统设置里手动授权一次）：
  1. 辅助功能（Accessibility）—— 给 python 和 cliclick，否则鼠标键盘动作无效
  2. 屏幕录制（Screen Recording）—— 否则截图只有壁纸、看不到窗口
"""
import base64
import json
import os
import re
import shutil
import subprocess
import time

from PIL import Image

import config

HERE = os.path.dirname(os.path.abspath(__file__))
SHOT = os.path.join(HERE, "state", "screen.png")
MAX_STEPS = 10

COMPUTER_SYSTEM = """你是 Mac 电脑操作助手。你会收到一张【当前屏幕截图】和用户的目标。请决定下一步操作，只输出一个 JSON 对象，不要输出任何解释。

可用 action 与字段：
- click：单击，字段 x、y（坐标，相对截图左上角）
- doubleclick：双击，字段 x、y
- rightclick：右键，字段 x、y
- type：输入文字，字段 text（要输入的内容，支持中文）
- key：按键/快捷键，字段 keys（如 "return"、"esc"、"cmd+c"、"cmd+space"、"cmd+tab"）
- scroll：滚动，字段 amount（正数向上滚，负数向下滚，如 300 或 -300）
- open：打开应用或网址，字段 app（应用名如 "备忘录"、"Safari"，或网址）
- done：目标已完成，字段 reply（给用户的中文总结，说清做了什么）
- fail：无法继续（如界面与目标无关、需要登录、看不清），字段 reply（中文说明原因）

规则：
1. 每次只做一个动作，做完我会把新截图发给你，你再看下一步。
2. 坐标用截图里的像素位置（左上角为 0,0），目标元素取中心点。
3. 输入文字前先点击输入框；输入中文用 type。
4. 谨慎操作：不要点「删除/购买/支付」等不可逆按钮，除非用户目标明确要求。
5. 目标完成或确实无法继续时，用 done/fail 结束。
6. 消息里会附「当前鼠标位置」坐标（截图看不到指针），判断鼠标是否到位以该坐标为准。
输出示例：{"action":"click","x":640,"y":420} 或 {"action":"done","reply":"已打开备忘录并输入了待办"}\n"""


# ---------- 屏幕 ----------

def screen_size():
    """主屏逻辑分辨率 (w, h)，单位点。"""
    try:
        import Quartz
        b = Quartz.CGDisplayBounds(Quartz.CGMainDisplayID())
        return int(b.size.width), int(b.size.height)
    except Exception:
        return None


def screenshot(path=SHOT):
    """截图并缩放到指定最大宽度，返回 (path, scale)。

    scale = 逻辑分辨率 / 图像像素；模型输出的图像坐标乘 scale 就是真实鼠标坐标。
    """
    r = subprocess.run(["screencapture", "-x", "-t", "png", path],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"screencapture 失败: {r.stderr.strip()}")
    img = Image.open(path).convert("RGB")
    logical = screen_size()
    max_w = config.pc_screen_width()
    if logical and img.size[0] > max_w:
        h = int(img.size[1] * max_w / img.size[0])
        img = img.resize((max_w, h), Image.LANCZOS)
        scale = logical[0] / max_w
    elif logical and img.size != logical:
        img = img.resize(logical, Image.LANCZOS)
        scale = 1.0
    else:
        scale = 1.0
    img.save(path, optimize=True)
    return path, scale


# ---------- 动作执行 ----------

def _run(cmd, *a):
    r = subprocess.run([cmd, *a], capture_output=True, text=True)
    if r.returncode != 0 or "Accessibility privileges not enabled" in r.stderr:
        raise PermissionError(
            "缺少「辅助功能」权限：请在 系统设置 → 隐私与安全性 → 辅助功能 里，"
            "把 Python 和 cliclick 都勾选上，然后再试。")
    return r


def _click_cli(action, x, y):
    flag = {"click": "c", "doubleclick": "dc", "rightclick": "rc",
            "move": "m"}[action]
    return _run("cliclick", f"{flag}:{int(x)},{int(y)}")


def _type_cli(text):
    return _run("cliclick", f"t:{text}")


def _key_cli(keys):
    return _run("cliclick", f"k:{keys}")


def _scroll_cli(amount):
    return _run("cliclick", f"w:{int(amount)}")


def _open(app):
    if re.match(r"^https?://", app):
        return _run("open", app)
    return _run("open", "-a", app)


def _click_quartz(action, x, y):
    import Quartz
    down, up = {
        "click": (Quartz.kCGEventLeftMouseDown, Quartz.kCGEventLeftMouseUp),
        "doubleclick": (Quartz.kCGEventLeftMouseDown, Quartz.kCGEventLeftMouseUp),
        "rightclick": (Quartz.kCGEventRightMouseDown, Quartz.kCGEventRightMouseUp),
        "move": (Quartz.kCGEventMouseMoved, None),
    }[action]
    pt = Quartz.CGPoint(int(x), int(y))
    if down == Quartz.kCGEventMouseMoved:
        e = Quartz.CGEventCreateMouseEvent(None, down, pt, Quartz.kCGMouseButtonLeft)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, e)
    else:
        e1 = Quartz.CGEventCreateMouseEvent(None, down, pt, Quartz.kCGMouseButtonLeft)
        e2 = Quartz.CGEventCreateMouseEvent(None, up, pt, Quartz.kCGMouseButtonLeft)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, e1)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, e2)
        if action == "doubleclick":
            Quartz.CGEventSetIntegerValueField(e1, Quartz.kCGMouseEventClickState, 2)
            Quartz.CGEventSetIntegerValueField(e2, Quartz.kCGMouseEventClickState, 2)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, e1)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, e2)


def _type_quartz(text):
    import Quartz
    for ch in text:
        ev = Quartz.CGEventCreateKeyboardEvent(None, 0, True)
        Quartz.CGEventKeyboardSetUnicodeString(ev, len(ch), [ch])
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)
        ev = Quartz.CGEventCreateKeyboardEvent(None, 0, False)
        Quartz.CGEventKeyboardSetUnicodeString(ev, len(ch), [ch])
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)


def _key_quartz(keys):
    # 用 osascript 处理快捷键/特殊键
    mod_map = {"cmd": "command down", "shift": "shift down", "alt": "option down",
               "ctrl": "control down"}
    parts = [p.strip() for p in keys.split("+")]
    mods, key = parts[:-1], parts[-1].lower()
    if mods:
        using = ", ".join(mod_map[m] for m in mods if m in mod_map)
        script = f'tell application "System Events" to keystroke "{key}" using {{{using}}}'
    elif key in ("return", "enter", "tab", "space", "delete", "escape"):
        script = f'tell application "System Events" to key code {_keycode(key)}'
    else:
        script = f'tell application "System Events" to keystroke "{key}"'
    r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"按键失败: {r.stderr.strip()}")


def _keycode(k):
    codes = {"return": 36, "escape": 53, "tab": 48, "space": 49, "delete": 51,
             "up": 126, "down": 125, "left": 123, "right": 124}
    return codes.get(k, 0)


def run_action(action, params):
    """执行单个动作；需要辅助功能权限时抛 PermissionError。"""
    cli = shutil.which("cliclick")
    if action in ("click", "doubleclick", "rightclick", "move"):
        x, y = int(params.get("x", 0)), int(params.get("y", 0))
        if cli:
            _click_cli(action, x, y)
        else:
            _click_quartz(action, x, y)
    elif action == "type":
        text = str(params.get("text", ""))
        if cli:
            _type_cli(text)
        else:
            _type_quartz(text)
    elif action == "key":
        keys = str(params.get("keys", ""))
        if cli:
            _key_cli(keys)
        else:
            _key_quartz(keys)
    elif action == "scroll":
        amount = int(params.get("amount", 0))
        if cli:
            _scroll_cli(amount)
        else:
            import Quartz
            ev = Quartz.CGEventCreateScrollWheelEvent(None, Quartz.kCGScrollEventUnitLine,
                                                      1, amount)
            Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)
    elif action == "open":
        _open(str(params.get("app", "")).strip())
    elif action == "wait":
        time.sleep(min(float(params.get("seconds", 1)), 5))
    else:
        raise RuntimeError(f"未知动作: {action}")


def _cursor_pos():
    """当前鼠标位置（逻辑点）。截图里看不到指针，靠它给模型反馈。"""
    try:
        import Quartz
        p = Quartz.CGEventGetLocation(Quartz.CGEventCreate(None))
        return int(p.x), int(p.y)
    except Exception:
        return None


# ---------- 视觉决策 ----------

def _decide(goal, image_path, scale=1.0):
    from nlp import _chat, _json_of, _settings
    s = _settings()  # flash
    with open(image_path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode()
    img_w, img_h = Image.open(image_path).size
    pos = _cursor_pos()
    pos_txt = ""
    if pos:
        # 给模型的是「图像坐标」，与截图像素一致，方便它直接点
        px, py = int(pos[0] / scale), int(pos[1] / scale)
        pos_txt = (f"当前鼠标位置（截图坐标）：({px},{py})。截图里看不到鼠标指针，"
                   f"请以这个坐标为准，已到位就直接 done。")
    messages = [
        {"role": "system", "content": COMPUTER_SYSTEM},
        {"role": "user", "content": [
            {"type": "text", "text": (f"用户目标：{goal}\n截图尺寸：{img_w}x{img_h}"
                                      f"（左上角为 0,0，中心是 {img_w//2},{img_h//2}）\n"
                                      f"{pos_txt}\n请决定下一步。")},
            {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{b64}"}},
        ]},
    ]
    # pc 的空间判断需要一点思考，单独用 low 档（比 none 稍贵，但少走弯路）
    return _json_of(_chat(messages, s["model"], s["key"], s["base"],
                          reasoning_effort="low"))


# ---------- 主循环 ----------

def run(goal, progress=None, max_steps=MAX_STEPS):
    """执行一个电脑操作目标。progress(text) 可选，用于给 Telegram 报进度。

    返回 {"ok": bool, "reply": str, "shot": 最后截图路径或 None}
    """
    def report(text):
        if progress:
            progress(text)

    last_reply = ""
    for step in range(1, max_steps + 1):
        path, scale = screenshot()
        d = _decide(goal, path, scale)
        action = str(d.get("action", "")).strip().lower()
        reply = str(d.get("reply", "")).strip()
        if step % 3 == 0 or action in ("done", "fail"):
            report(f"🖥 第 {step} 步：{reply or action}")
        if action == "done":
            return {"ok": True, "reply": reply or "已完成", "shot": path}
        if action == "fail":
            return {"ok": False, "reply": reply or "无法继续", "shot": path}
        # 模型坐标是「图像像素」，换算回逻辑点再执行
        if scale != 1.0 and action in ("click", "doubleclick", "rightclick", "move"):
            try:
                d["x"] = int(int(d.get("x", 0)) * scale)
                d["y"] = int(int(d.get("y", 0)) * scale)
            except (TypeError, ValueError):
                pass
        run_action(action, d)
        time.sleep(0.8)
    return {"ok": False,
            "reply": f"已执行 {max_steps} 步仍未完成：{reply or '（无说明）'}",
            "shot": SHOT}
