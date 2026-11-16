"""Shared configuration: loads .env into os.environ and exposes typed settings."""
import os

HERE = os.path.dirname(os.path.abspath(__file__))


def load_env(path=None):
    """Load KEY=VALUE pairs from a .env file without overriding the environment."""
    p = path or os.path.join(HERE, ".env")
    if not os.path.exists(p):
        return
    with open(p, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"\''))


def get(name, default=None):
    load_env()
    return os.environ.get(name, default)


def _ints(value):
    out = set()
    for part in (value or "").split(","):
        part = part.strip()
        if part.lstrip("-").isdigit():
            out.add(int(part))
    return out


def allowed_ids():
    """Numeric Telegram user/chat ids permitted to run bot commands.

    Falls back to TELEGRAM_CHAT_ID so the daily-push chat can also command the bot.
    Empty set = allow nobody (safe default).
    """
    return _ints(get("TELEGRAM_ALLOWED_IDS") or get("TELEGRAM_CHAT_ID"))


def chat_id():
    v = (get("TELEGRAM_CHAT_ID") or "").strip()
    return int(v) if v.lstrip("-").isdigit() else None


def daily_time():
    """(hour, minute) for the daily next-day schedule push, in local time."""
    raw = (get("DAILY_TIME") or "20:30").strip()
    hh, _, mm = raw.partition(":")
    return int(hh), int(mm)


def deepseek_models():
    """(simple, hard) model ids: 简单任务/图像用 flash，难题（改代码）用 pro."""
    return (
        get("DEEPSEEK_MODEL") or "deepseek-flash",
        get("DEEPSEEK_MODEL_HARD") or "deepseek-v4-pro",
    )


def reasoning_efforts():
    """(flash, pro) reasoning_effort：flash 默认关思考省 token，pro 用 medium 保质量."""
    return (
        get("DEEPSEEK_FLASH_REASONING") or "none",
        get("DEEPSEEK_PRO_REASONING") or "medium",
    )


def pc_screen_width():
    """电脑控制截图的最大宽度（像素），越小越省视觉 token。"""
    try:
        return max(640, min(int(get("PC_SCREEN_WIDTH") or 1024), 1792))
    except ValueError:
        return 1024
