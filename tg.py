"""Minimal Telegram Bot API client (long polling) built on requests."""
import os

import requests
from PIL import Image

import config


class Telegram:
    def __init__(self, token=None):
        self.token = token or config.get("TELEGRAM_BOT_TOKEN")
        if not self.token:
            raise RuntimeError("缺少 TELEGRAM_BOT_TOKEN，请先在 .env 里配置")
        self.base = f"https://api.telegram.org/bot{self.token}"

    def _post(self, method, data=None, files=None, timeout=60):
        try:
            r = requests.post(f"{self.base}/{method}", data=data, files=files, timeout=timeout)
            d = r.json()
        except Exception as e:  # never leak the token into error text
            raise RuntimeError(f"{method} 请求失败: {str(e).replace(self.token, '[REDACTED]')}")
        if not d.get("ok"):
            raise RuntimeError(f"{method} 失败: {d.get('description')}")
        return d["result"]

    def get_me(self):
        return self._post("getMe")

    def send_message(self, chat_id, text, parse_mode=None):
        data = {"chat_id": chat_id, "text": text}
        if parse_mode:
            data["parse_mode"] = parse_mode
        return self._post("sendMessage", data=data)

    def send_photo(self, chat_id, path, caption=None):
        w, h = Image.open(path).size
        # sendPhoto limits: w+h <= 10000 and ratio <= 20; else send uncompressed as document
        method, field = ("sendPhoto", "photo") if (w + h <= 10000 and h / w <= 20) else ("sendDocument", "document")
        data = {"chat_id": chat_id}
        if caption:
            data["caption"] = caption
        with open(path, "rb") as f:
            return self._post(method, data=data,
                              files={field: (os.path.basename(path), f, "image/png")})

    def get_updates(self, offset=None, timeout=50):
        data = {"timeout": timeout}
        if offset is not None:
            data["offset"] = offset
        try:
            r = requests.post(f"{self.base}/getUpdates", data=data, timeout=timeout + 15)
            d = r.json()
        except Exception as e:  # never leak the token into logs
            raise RuntimeError(f"getUpdates 请求失败: {str(e).replace(self.token, '[REDACTED]')}")
        if not d.get("ok"):
            raise RuntimeError(f"getUpdates 失败: {d.get('description')}")
        return d["result"]

    def download_file(self, file_id):
        """下载文件（如照片）原始字节。"""
        info = self._post("getFile", data={"file_id": file_id})
        url = f"https://api.telegram.org/file/bot{self.token}/{info['file_path']}"
        try:
            r = requests.get(url, timeout=60)
            r.raise_for_status()
            return r.content
        except Exception as e:  # never leak the token into error text
            raise RuntimeError(f"下载文件失败: {str(e).replace(self.token, '[REDACTED]')}")
