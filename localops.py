"""机器人自维护：只读诊断 + 代码修复/功能开发任务编排（全部在本机执行）。

诊断操作（tail 日志 / 状态 / 代码检查 / 重启）直接执行；
修复 bug / 开发新功能走同一条管道：先用 DeepSeek(pro) 生成改动，再交给独立的
fixworker 进程应用 + 校验 + 重启，失败自动回滚——这样即使 bot 自己被改崩，
worker 仍能回滚。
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

# 只允许 worker 改动这些项目内 .py 文件（白名单，防止模型乱写敏感文件）
EDITABLE = {"bot.py", "nlp.py", "outlook_graph.py", "schedule_card.py",
            "tg.py", "todo.py", "config.py", "localops.py", "fixworker.py"}

# 功能开发时允许【新建】的 .py 文件名约束（根目录、下划线命名、避开标准库冲突）
NEW_FILE_RE = re.compile(r"^[a-z][a-z0-9_]*\.py$")
NAME_BLACKLIST = {"os", "sys", "json", "time", "re", "io", "base64", "shutil",
                  "subprocess", "random", "string", "math", "requests", "urllib3",
                  "PIL", "argparse", "datetime", "config", "tg", "nlp", "todo"}

# 供模型读的上下文文件
CONTEXT_FILES = sorted(EDITABLE) + ["requirements.txt"]


def _launchctl(*args):
    return subprocess.run(["launchctl", *args], capture_output=True, text=True)


def tail_log(n=20):
    p = os.path.join(HERE, "logs", "launchd.out.log")
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            lines = [l.rstrip() for l in f.readlines()[-n:]]
    except FileNotFoundError:
        return "（还没有日志文件）"
    return "\n".join(lines) or "（日志为空）"


def bot_status():
    out = _launchctl("print", f"gui/{os.getuid()}/{LABEL}").stdout
    state = "运行中" if "state = running" in out else "未运行"
    pid = ""
    for line in out.splitlines():
        if "pid =" in line:
            pid = line.split("pid =")[-1].strip()
            break
    return (f"🤖 机器人状态：{state}"
            + (f"（pid {pid}）" if pid else "")
            + "\n最近日志：\n" + "\n".join(f"  {l}" for l in tail_log(3).splitlines()))


def _compile_check():
    """内存编译所有 .py（不写 .pyc），返回错误列表。"""
    problems = []
    for f in sorted(os.listdir(HERE)):
        if f.endswith(".py"):
            p = os.path.join(HERE, f)
            try:
                with open(p, encoding="utf-8") as fh:
                    compile(fh.read(), p, "exec")
            except SyntaxError as e:
                problems.append(f"{f}: {e}")
    return problems


def code_check():
    problems = _compile_check()
    for mod in ("bot", "nlp", "localops", "fixworker", "outlook_graph",
                "schedule_card", "tg", "todo", "config"):
        r = subprocess.run([sys.executable, "-c", f"import {mod}"],
                           cwd=HERE, capture_output=True, text=True)
        if r.returncode != 0:
            problems.append(f"import {mod} 失败:\n{r.stderr.strip()[-400:]}")
    if problems:
        return "❌ 检查发现问题：\n" + "\n".join(problems[:6])
    return "✅ 代码检查通过：所有 .py 语法与导入正常"


def restart_bot(verify=True):
    """kickstart 机器人；verify=True 时等待并回报新状态（供 CLI/worker 用）。

    注意：在 bot 进程内调用时进程会被 SIGKILL，所以 bot 里走 bot.py 的专用路径。
    """
    r = _launchctl("kickstart", "-k", f"gui/{os.getuid()}/{LABEL}")
    if r.returncode != 0:
        return f"⚠️ 重启失败：{r.stderr.strip()}"
    if not verify:
        return "🔁 已发出重启指令"
    time.sleep(4)
    out = _launchctl("print", f"gui/{os.getuid()}/{LABEL}").stdout
    state = "运行中" if "state = running" in out else "未运行"
    pid = ""
    for line in out.splitlines():
        if "pid =" in line:
            pid = line.split("pid =")[-1].strip()
            break
    return f"✅ 已重启，状态：{state}" + (f"（pid {pid}）" if pid else "")


def prepare_context(issue=None):
    """构建给 pro 的项目上下文。有 issue 时先用 flash 挑相关文件，省 pro 的 token。"""
    py_files = [f for f in CONTEXT_FILES
                if f.endswith(".py") and os.path.exists(os.path.join(HERE, f))]
    picked = []
    if issue and py_files:
        try:
            import nlp
            summaries = []
            for f in py_files:
                with open(os.path.join(HERE, f), encoding="utf-8") as fh:
                    first = fh.readline().strip().strip('"').strip()
                summaries.append((f, first[:60] or f))
            picked = nlp.pick_files(summaries, issue)
        except Exception:
            picked = []
    names = picked or py_files
    parts = []
    for f in names:
        with open(os.path.join(HERE, f), encoding="utf-8") as fh:
            parts.append(f"===== 文件：{f} =====\n{fh.read()}")
    # 始终附上 requirements.txt（很短，帮助模型了解可用依赖）
    req = os.path.join(HERE, "requirements.txt")
    if os.path.exists(req) and "requirements.txt" not in names:
        with open(req, encoding="utf-8") as fh:
            parts.append("===== 文件：requirements.txt =====\n" + fh.read())
    return "\n\n".join(parts)


def _check_files(patch, kind):
    """校验模型返回的文件清单：fix 只能改已有文件，dev 允许新建合规 .py。"""
    files = patch.get("files")
    if not isinstance(files, list):
        raise RuntimeError("模型返回的格式错误（缺 files）")
    out = []
    for f in files:
        path = str(f.get("path", "")).strip()
        if "/" in path or path.startswith(".") or not path:
            raise RuntimeError(f"不允许的文件路径：{path or '(空)'}")
        if path in EDITABLE:
            pass
        elif kind == "feature" and NEW_FILE_RE.match(path) and path not in NAME_BLACKLIST:
            pass
        else:
            raise RuntimeError(f"模型想改不允许的文件：{path}")
        out.append({"path": path, "content": str(f.get("content", ""))})
    deps = []
    for d in (patch.get("deps") or []):
        d = str(d).strip()
        if d and re.match(r"^[A-Za-z0-9_.-]+$", d) and len(d) <= 64:
            deps.append(d)
    return out, deps


def request_changes(kind, description):
    """用 DeepSeek(pro) 生成改动。kind: 'fix' 修 bug / 'feature' 开发功能。

    返回 {"files": [...], "deps": [...], "message": ...}（已校验）。
    """
    import nlp
    ctx = prepare_context(description)
    if kind == "fix":
        patch = nlp.gen_patch(ctx, description)
    else:
        patch = nlp.gen_feature(ctx, description)
    files, deps = _check_files(patch, kind)
    return {"files": files, "deps": deps,
            "message": str(patch.get("message") or "").strip()}


def start_worker(chat_id, kind, description):
    """生成改动并交给后台 worker 应用（自动回滚）。返回给用户的第一句回复。"""
    patch = request_changes(kind, description)
    if not patch["files"]:
        label = "修改方案" if kind == "fix" else "实现方案"
        return f"⚠️ 模型没有给出{label}：{patch['message']}"[:900]

    state_dir = os.path.join(HERE, "state")
    os.makedirs(state_dir, exist_ok=True)
    task_path = os.path.join(state_dir, "fix_task.json")
    with open(task_path, "w", encoding="utf-8") as f:
        json.dump({"chat_id": chat_id, "kind": kind, "created": datetime.now().isoformat(),
                   "files": patch["files"], "deps": patch["deps"],
                   "message": patch["message"]}, f, ensure_ascii=False)

    log_path = os.path.join(HERE, "logs", "fixworker.out.log")
    os.makedirs(os.path.dirname(log_path), exist_ok=True)
    lf = open(log_path, "a", encoding="utf-8")
    kind_label = "修复" if kind == "fix" else "功能开发"
    lf.write(f"[{datetime.now():%Y-%m-%d %H:%M:%S}] 收到{kind_label}任务，"
             f"改动 {[f['path'] for f in patch['files']]} 依赖 {patch['deps']}\n")
    lf.flush()
    # 独立进程、独立会话：即使 kickstart 杀掉 bot，worker 也能完成回滚
    subprocess.Popen([sys.executable, os.path.join(HERE, "fixworker.py"), task_path],
                     cwd=HERE, stdout=lf, stderr=subprocess.STDOUT, start_new_session=True)
    dep_txt = f"，安装依赖 {'、'.join(patch['deps'])}" if patch["deps"] else ""
    return (f"🔧 改动已生成（{len(patch['files'])} 个文件："
            f"{'、'.join(f['path'] for f in patch['files'])}{dep_txt}），"
            f"已交给后台进程应用，校验失败会自动回滚，稍后在这里汇报结果。")


def start_fix(chat_id, issue):
    """生成修复补丁并交给后台 worker（自动回滚）。"""
    return start_worker(chat_id, "fix", issue)


def start_dev(chat_id, requirement):
    """生成新功能实现并交给后台 worker（自动回滚）。"""
    return start_worker(chat_id, "feature", requirement)


def rollback_files():
    """恢复最近一次备份（不重启）。返回结果文本或 None。"""
    rb_dir = os.path.join(HERE, "state", "rollback")
    if not os.path.isdir(rb_dir):
        return None
    snaps = sorted(os.listdir(rb_dir), reverse=True)
    if not snaps:
        return None
    src = os.path.join(rb_dir, snaps[0])
    restored = []
    # 恢复备份文件
    for f in os.listdir(src):
        if f.endswith(".py") and f != "rollback_meta.json":
            shutil.copy2(os.path.join(src, f), os.path.join(HERE, f))
            restored.append(f)
    # 删除任务里新建的文件，还原 requirements.txt
    meta_path = os.path.join(src, "rollback_meta.json")
    if os.path.exists(meta_path):
        with open(meta_path, encoding="utf-8") as fh:
            meta = json.load(fh)
        for f in meta.get("new_files", []):
            dst = os.path.join(HERE, f)
            if os.path.exists(dst):
                os.remove(dst)
        if meta.get("requirements_backed_up"):
            bak = os.path.join(src, "requirements.txt")
            if os.path.exists(bak):
                shutil.copy2(bak, os.path.join(HERE, "requirements.txt"))
    if not restored:
        return "⚠️ 备份里没有可恢复的文件"
    return f"⏪ 已回滚到 {snaps[0]}（{len(restored)} 个文件）"


def rollback_last():
    """恢复最近一次备份并重启（供 CLI/worker 等独立进程使用）。"""
    txt = rollback_files()
    if not txt:
        return "⚠️ 没有可回滚的备份"
    return f"{txt}。{restart_bot(verify=True)}"
