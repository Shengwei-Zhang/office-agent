#!/usr/bin/env python3
"""应用代码改动（修 bug / 开发新功能）的独立 worker（自动回滚兜底）。

用法: python3 fixworker.py state/fix_task.json

流程：备份 → 安装新依赖(如有) → 写文件 → 校验（编译 + 导入）→ 重启 bot → 验证启动
     任何一步失败 → 还原备份 → 重启 → 用 Telegram 报告。
独立进程 + 独立会话：即使 bot 本身被改崩/被杀，回滚照常执行。
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
LABEL = "com.zhangsw.office-agent"
EDITABLE = {"bot.py", "nlp.py", "outlook_graph.py", "schedule_card.py",
            "tg.py", "todo.py", "config.py", "localops.py", "fixworker.py"}
NEW_FILE_RE = re.compile(r"^[a-z][a-z0-9_]*\.py$")
NAME_BLACKLIST = {"os", "sys", "json", "time", "re", "io", "base64", "shutil",
                  "subprocess", "random", "string", "math", "requests", "urllib3",
                  "PIL", "argparse", "datetime", "config", "tg", "nlp", "todo"}


def log(msg):
    print(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {msg}", flush=True)


def send(chat_id, text):
    try:
        import config
        import tg
        config.load_env()
        tg.Telegram().send_message(chat_id, text[:3900])
    except Exception as e:
        log(f"发送 Telegram 消息失败: {e}")


def _valid_path(path):
    if path in EDITABLE:
        return True
    return bool(NEW_FILE_RE.match(path)) and path not in NAME_BLACKLIST


def backup(paths, deps):
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    snap = os.path.join(HERE, "state", "rollback", ts)
    os.makedirs(snap, exist_ok=True)
    new_files = []
    for p in paths:
        src = os.path.join(HERE, p)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(snap, p))
        else:
            new_files.append(p)
    req_backed = False
    if deps:
        req = os.path.join(HERE, "requirements.txt")
        if os.path.exists(req):
            shutil.copy2(req, os.path.join(snap, "requirements.txt"))
            req_backed = True
    with open(os.path.join(snap, "rollback_meta.json"), "w", encoding="utf-8") as f:
        json.dump({"new_files": new_files, "requirements_backed_up": req_backed},
                  f, ensure_ascii=False)
    # 只保留最近 10 份备份
    rb = os.path.join(HERE, "state", "rollback")
    snaps = sorted(os.listdir(rb), reverse=True)
    for old in snaps[10:]:
        shutil.rmtree(os.path.join(rb, old), ignore_errors=True)
    return snap, new_files


def restore(snap, paths):
    for p in paths:
        bak = os.path.join(snap, p)
        dst = os.path.join(HERE, p)
        if os.path.exists(bak):
            shutil.copy2(bak, dst)
        else:
            os.path.exists(dst) and os.remove(dst)
    req_bak = os.path.join(snap, "requirements.txt")
    if os.path.exists(req_bak):
        shutil.copy2(req_bak, os.path.join(HERE, "requirements.txt"))
    log("已回滚备份: " + snap)


def install_deps(deps):
    if not deps:
        return None
    r = subprocess.run([sys.executable, "-m", "pip", "install", "-q", *deps],
                       capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        return f"pip 安装失败: {r.stderr.strip()[-500:]}"
    req_path = os.path.join(HERE, "requirements.txt")
    with open(req_path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    for d in deps:
        if d not in lines:
            lines.append(d)
    with open(req_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    return None


def validate(new_modules=()):
    for f in sorted(os.listdir(HERE)):
        if f.endswith(".py"):
            p = os.path.join(HERE, f)
            try:
                with open(p, encoding="utf-8") as fh:
                    compile(fh.read(), p, "exec")  # 内存编译，不写 .pyc
            except SyntaxError as e:
                return f"{f}: {e}"
    mods = ("bot", "nlp", "localops", "fixworker", "outlook_graph",
            "schedule_card", "tg", "todo", "config") + tuple(new_modules)
    for mod in mods:
        r = subprocess.run([sys.executable, "-c", f"import {mod}"],
                           cwd=HERE, capture_output=True, text=True)
        if r.returncode != 0:
            return f"import {mod} 失败:\n{r.stderr.strip()[-500:]}"
    return None


def kickstart():
    r = subprocess.run(["launchctl", "kickstart", "-k", f"gui/{os.getuid()}/{LABEL}"],
                       capture_output=True, text=True)
    return r.returncode == 0


def _line_ts(line):
    """提取日志行开头的 [YYYY-MM-DD HH:MM:SS] 时间戳（epoch 秒），无则 None。"""
    try:
        return datetime.strptime(line[1:20], "%Y-%m-%d %H:%M:%S").timestamp()
    except (ValueError, IndexError):
        return None


def startup_result(t0):
    """返回 'ok' | 'crash' | 'unknown'：重启后机器人是否正常启动。"""
    out = subprocess.run(["launchctl", "print", f"gui/{os.getuid()}/{LABEL}"],
                         capture_output=True, text=True).stdout
    running = "state = running" in out
    p = os.path.join(HERE, "logs", "launchd.out.log")
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            lines = f.readlines()[-15:]
    except FileNotFoundError:
        lines = []
    boot = crash = False
    for l in lines:
        ts = _line_ts(l)
        if ts is None or ts < t0 - 3:
            continue
        if "机器人已启动" in l:
            boot = True
        if "Traceback" in l or "Error" in l:
            crash = True
    if crash:
        return "crash"
    if boot:
        return "ok"
    if not running:
        return "crash"
    return "unknown"


def main():
    if len(sys.argv) != 2:
        log("用法: python3 fixworker.py state/fix_task.json")
        return 1
    with open(sys.argv[1], encoding="utf-8") as f:
        task = json.load(f)
    chat_id = task["chat_id"]
    kind = task.get("kind", "fix")
    files = task["files"]
    deps = task.get("deps") or []
    paths = [f["path"] for f in files]
    label = "修复" if kind == "fix" else "功能开发"
    log(f"开始执行{label}任务: {paths} 依赖 {deps}")

    send(chat_id, f"🔧 开始应用改动（{label}，文件：{'、'.join(paths)}）…")

    for f in files:  # 最后一道防线：只允许白名单/合规新文件
        if not _valid_path(f["path"]):
            send(chat_id, f"❌ 任务包含不允许的文件 {f['path']}，已取消")
            return 1

    snap, new_files = backup(paths, deps)

    err = install_deps(deps)
    if err:
        restore(snap, paths)
        kickstart()
        send(chat_id, f"❌ 依赖安装失败，已自动回滚：\n{err[:600]}")
        return 1

    for f in files:
        with open(os.path.join(HERE, f["path"]), "w", encoding="utf-8") as fh:
            fh.write(f["content"])
    log("改动已写入")

    new_mods = [p[:-3] for p in new_files if p.endswith(".py")]
    err = validate(new_mods)
    if err:
        restore(snap, paths)
        kickstart()
        send(chat_id, f"❌ 校验失败，已自动回滚：\n{err[:600]}")
        return 1
    log("校验通过（语法 + 导入）")

    t0 = time.time()
    if not kickstart():
        restore(snap, paths)
        kickstart()
        send(chat_id, "❌ 重启命令失败，已自动回滚")
        return 1
    time.sleep(5)

    result = startup_result(t0)
    if result == "crash":
        restore(snap, paths)
        kickstart()
        send(chat_id, "⚠️ 新代码启动异常，已自动回滚到上一版本，机器人已恢复旧代码。")
        return 1
    if result == "unknown":
        send(chat_id, "✅ 改动已应用并重启；因 Telegram 网络可能不通，未能确认启动日志。"
                      "若机器人没反应，对我说「回滚上次修复」。")
        return 0
    send(chat_id, f"✅ {label}已部署、重启成功。" + (task.get("message") or ""))
    log(f"{label}成功")
    return 0


if __name__ == "__main__":
    sys.exit(main())
