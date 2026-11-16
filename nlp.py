"""DeepSeek 自然语言意图识别：把用户的话解析成结构化动作。

只做「理解」，不执行任何本机操作；真正干活仍在 bot.py / localops.py / fixworker.py
里调用本机模块完成。

模型路由：简单任务（意图识别、闲聊、看图片）用 flash；难题（生成代码补丁）用 pro。
"""
import base64
import json
import os
import re
from datetime import date, datetime

import requests

import config


def _settings(model=None):
    simple, hard = config.deepseek_models()
    fl_reason, pro_reason = config.reasoning_efforts()
    return {
        "key": config.get("DEEPSEEK_API_KEY"),
        "base": (config.get("DEEPSEEK_BASE_URL") or "https://api.deepseek.com").rstrip("/"),
        "model": model or simple,
        "hard": hard,
        "flash_reasoning": fl_reason,
        "pro_reasoning": pro_reason,
    }


def _log_usage(model, usage):
    """把每次调用的 token 用量追加到 logs/token.log（用于监控成本）。"""
    try:
        p = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs", "token.log")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        line = (f"{datetime.now():%Y-%m-%d %H:%M:%S} model={model} "
                f"in={usage.get('prompt_tokens', 0)} out={usage.get('completion_tokens', 0)} "
                f"cached={usage.get('prompt_cache_hit_tokens', 0)}")
        with open(p, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


SYSTEM_PROMPT = """你是本机办公助手「maktub」的意图识别模块。用户会用中文自然语言跟你对话，可能附带一张截图。请把用户的话（结合截图内容）解析成一个 JSON 对象，只输出 JSON，不要输出任何解释或多余文字。

可用的 action 及字段：
- today：查看今天的日程（无字段）
- tomorrow：查看明天的日程（无字段）
- schedule：查看指定日期日程，字段 date（格式 YYYY-MM-DD）
- inbox：查看未读邮件，字段 n（数量，1~30，可省略，默认 10）
- todo_add：添加待办，字段 text（待办内容）
- todo_list：查看待办列表（无字段）
- todo_done：标记待办完成，字段 id（待办编号，数字）
- todo_del：删除待办，字段 id（待办编号，数字）
- log：查看机器人运行日志，字段 n（行数，可省略，默认 20）
- status：查看机器人运行状态（进程/最近日志），无字段
- check：检查项目代码是否有语法/导入错误，无字段
- restart：重启机器人，无字段
- fix：修复本机代码问题/bug，字段 text（问题描述：要把用户说的现象、以及截图里能看到的具体信息都写清楚）
- rollback：回滚上一次代码修改，无字段
- pc：控制/操作电脑（打开应用、点击界面、输入文字、操作菜单等），字段 text（完整操作目标，例如「打开备忘录，新建一个标题为周报的笔记」）
- dev：开发/新增一个功能，字段 text（功能需求描述，写清楚要什么、怎么用）
- chat：无法归类，或纯闲聊/提问/感谢，字段 reply（给用户的中文自然回复）

归类规则：
1. 提到「明天/明日」的日程 → tomorrow；「今天/今日」→ today；带具体日期（含「周X」「几号」等能确定的日期）→ schedule 并给出 YYYY-MM-DD 的 date。
2. 提到「邮件/收件箱/未读」→ inbox。
3. 「记一下/记个/待办/提醒我」+ 内容 → todo_add；「看看/列一下待办」→ todo_list；「完成/做完第N个待办」→ todo_done；「删掉/删除第N个待办」→ todo_del。
4. 提到「日志/报错」→ log；「状态/进程/还活着吗」→ status；「检查代码/语法」→ check；「重启」→ restart。
5. 提到「修一下/修复/有 bug/改代码/帮我改」→ fix，text 写清问题现象与要求。
6. 提到「回滚/还原上次的修改/撤销修复」→ rollback。
7. 提到「控制电脑/操作电脑/帮我用鼠标/帮我打开某应用并点…/帮我操作界面」→ pc，text 写清完整操作目标。
8. 明确表达要「开发/新增/加一个/实现一个」新功能（如「帮我开发一个查天气功能」「加上每天定时提醒」）→ dev，text 写清功能需求。只是问「能不能/支持吗」→ chat。
9. 其余或不确定 → chat，reply 要友好、简短、中文，并说明本机办公助手能帮你看日程、查邮件、记待办、看日志、检查代码、修复 bug、操作电脑；如果用户想要一个目前没有的功能，回复：这个功能目前还没有，但我可以为你开发，回复「帮我开发：xxx」即可。

只输出一个 JSON 对象，例如 {"action":"tomorrow"} 或 {"action":"fix","text":"……"} 或 {"action":"chat","reply":"……"}。"""


PATCH_SYSTEM = """你是一名资深 Python 工程师，正在维护用户本机上的一个 Telegram 办公助手项目。下面是项目的文件内容。用户报告了一个问题，请你修复它。

只输出一个 JSON 对象，不要输出任何解释或多余文字，格式：
{"files":[{"path":"相对路径","content":"修改后的完整文件内容"}],"message":"给用户的一句话说明（中文，简短）"}

规则：
1. path 只能从给出的文件名里选（.py 文件），必须是完整文件名（不含目录）。
2. content 必须是该文件的【完整新内容】，不是补丁片段、不是 diff。
3. 不要改动 .env、state/、logs/、output/、.claude/ 等敏感文件；不要引入新的第三方依赖（现有依赖：requests、Pillow、urllib3、pyobjc）。
4. 只做解决问题所需的最小改动；保持现有代码风格（中文注释、print 日志）。
5. 如果问题无法通过改代码解决（例如需要用户操作、缺少信息），输出 {"files":[],"message":"无法修复的原因（中文）"}。"""


FEATURE_SYSTEM = """你是一名资深 Python 工程师，正在维护用户本机上的一个 Telegram 办公助手项目。下面是项目的文件内容。用户想要一个新功能，请你实现它。

只输出一个 JSON 对象，不要输出任何解释或多余文字，格式：
{"files":[{"path":"文件名","content":"完整文件内容"}],"deps":["需要新安装的 pip 包名（没有就留空数组）"],"message":"给用户的一句话说明（中文，简短）"}

规则：
1. path 可以是项目里已有的 .py 文件，也可以是【新建】的 .py 文件；文件只放项目根目录，用小写字母/数字/下划线命名，不要用 os、sys、json、time 等与标准库冲突的名字。
2. content 必须是该文件的【完整内容】，新文件也要完整；不要输出 diff 片段。
3. 需要新第三方依赖时把包名填进 deps（现有依赖：requests、Pillow、urllib3、pyobjc），用不到就留空数组；不要手动改 requirements.txt（系统会自动同步）。
4. 不要改动 .env、state/、logs/、output/、.claude/ 等敏感内容；不要删掉已有功能；尽量复用现有模块（config、tg、nlp、localops、todo、pc 等）。
5. 新命令要接进 bot.py 的命令分发表和 help_text()，并更新 bot.py 顶部 docstring；保持现有代码风格（中文注释、print 日志）。
6. 如果功能无法实现（需要账号、外部服务、用户配合等），输出 {"files":[],"deps":[],"message":"无法实现的原因（中文）"}。"""


def _chat(messages, model, key, base, image_data=None, image_mime=None,
          reasoning_effort=None):
    """POST to DeepSeek chat/completions; returns the assistant text content.

    reasoning_effort 未指定时按模型自动选：flash 默认关思考（省 token），pro 用 medium。
    """
    if reasoning_effort is None:
        s = _settings()
        reasoning_effort = (s["pro_reasoning"] if "pro" in model else s["flash_reasoning"])
    payload = {
        "model": model,
        "messages": messages,
        "temperature": 0.1,
        "stream": False,
    }
    if reasoning_effort:
        payload["reasoning_effort"] = reasoning_effort
    if image_data is not None:  # 视觉输入只支持 flash；调用方负责用对模型
        user_msg = payload["messages"][-1]
        user_msg["content"] = [
            {"type": "text", "text": user_msg["content"]},
            {"type": "image_url", "image_url": {
                "url": f"data:{image_mime or 'image/jpeg'};base64,{base64.b64encode(image_data).decode()}"}},
        ]

    try:
        r = requests.post(
            f"{base}/chat/completions",
            headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            json=payload,
            timeout=180,
        )
    except Exception as e:  # 网络/超时等，绝不带 key
        raise RuntimeError(f"意图识别请求失败: {e}")

    if r.status_code != 200:
        try:
            detail = r.json().get("error", {}).get("message", r.text[:200])
        except Exception:
            detail = r.text[:200]
        raise RuntimeError(f"意图识别接口返回 {r.status_code}: {detail}")

    try:
        data = r.json()
        _log_usage(model, data.get("usage") or {})
        return data["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError):
        raise RuntimeError("意图识别接口返回格式异常")


def _json_of(content):
    content = re.sub(r"^```(?:json)?\s*|\s*```$", "", (content or "").strip()).strip()
    try:
        obj = json.loads(content)
    except json.JSONDecodeError:
        raise RuntimeError("意图识别结果不是合法 JSON")
    if not isinstance(obj, dict):
        raise RuntimeError("意图识别结果格式错误")
    return obj


def parse_intent(text, today=None, image_data=None, image_mime=None):
    """用 flash 解析意图。返回 {"action": ..., ...字段}；接口异常抛 RuntimeError。

    带截图时 image_data 为图片字节，模型会把截图内容合并进动作描述（如 fix 的 text）。
    """
    s = _settings()  # 默认 flash
    if not s["key"]:
        raise RuntimeError("缺少 DEEPSEEK_API_KEY，请先在 .env 里配置")

    today = today or date.today()
    user_content = f"今天是 {today.isoformat()}。用户说：{text}"
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": user_content},
    ]
    return _json_of(_chat(messages, s["model"], s["key"], s["base"],
                          image_data=image_data, image_mime=image_mime))


def gen_patch(project_context, issue):
    """用 pro 生成代码修复补丁。返回 {"files": [...], "message": ...}。"""
    s = _settings()  # hard 模型
    if not s["key"]:
        raise RuntimeError("缺少 DEEPSEEK_API_KEY，请先在 .env 里配置")
    messages = [
        {"role": "system", "content": PATCH_SYSTEM},
        {"role": "user", "content": f"项目文件内容：\n\n{project_context}\n\n用户报告的问题：{issue}"},
    ]
    return _json_of(_chat(messages, s["hard"], s["key"], s["base"]))


def gen_feature(project_context, requirement):
    """用 pro 生成新功能实现。返回 {"files": [...], "deps": [...], "message": ...}。"""
    s = _settings()  # hard 模型
    if not s["key"]:
        raise RuntimeError("缺少 DEEPSEEK_API_KEY，请先在 .env 里配置")
    messages = [
        {"role": "system", "content": FEATURE_SYSTEM},
        {"role": "user", "content": f"项目文件内容：\n\n{project_context}\n\n用户想要的新功能：{requirement}"},
    ]
    return _json_of(_chat(messages, s["hard"], s["key"], s["base"]))


PICK_SYSTEM = """你是代码检索助手。下面是一个 Python 项目的文件清单（文件名 + 一句话说明）。用户有一个问题/需求，请你选出解决它【必须看的文件】，只输出 JSON：{"files":["文件名",...]}，最多 6 个，按重要程度排序；不确定就多选；没有合适的就空数组。不要输出别的文字。"""


def pick_files(file_summaries, issue):
    """用 flash 从文件清单里挑出相关问题相关的文件（省 pro 上下文 token）。"""
    s = _settings()  # flash
    if not s["key"]:
        raise RuntimeError("缺少 DEEPSEEK_API_KEY，请先在 .env 里配置")
    listing = "\n".join(f"- {name}: {doc}" for name, doc in file_summaries)
    messages = [
        {"role": "system", "content": PICK_SYSTEM},
        {"role": "user", "content": f"文件清单：\n{listing}\n\n问题/需求：{issue}"},
    ]
    try:
        obj = _json_of(_chat(messages, s["model"], s["key"], s["base"]))
        files = [str(f).strip() for f in (obj.get("files") or [])]
        return [f for f in files if f and "/" not in f]
    except Exception:
        return []  # 选文件失败就退回全量上下文，保正确性
