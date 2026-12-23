"""Per-user model profiles. Never expose saved secrets in HTTP responses."""
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import tempfile
import threading
import uuid

from fastapi import HTTPException


class Blob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]


def _dpapi(data, *, protect):
    if os.name != "nt":
        raise HTTPException(503, "本地加密保存需要 Windows。")
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    fn = crypt.CryptProtectData if protect else crypt.CryptUnprotectData
    fn.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                   ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    fn.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    buf = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.addressof(buf))
    out = Blob()
    # CRYPTPROTECT_UI_FORBIDDEN only. Scope stays with the current Windows user.
    if not fn(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(out)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(out.data, out.size)
    finally:
        ctypes.memset(out.data, 0, out.size)
        kernel.LocalFree(out.data)


class Profiles:
    def __init__(self, path=None):
        self.path = path or Path(os.environ.get("LOCALAPPDATA", Path.home())) / "OpticalCanvas" / "profiles.dat"
        self.lock = threading.RLock()

    def _load(self):
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            return {"profiles": {}, "active": None}
        except OSError:
            raise HTTPException(500, "无法读取本地模型配置。") from None
        try:
            data = json.loads(_dpapi(raw, protect=False))
            if not isinstance(data["profiles"], dict) or "active" not in data:
                raise ValueError()
            return data
        except (OSError, ValueError, TypeError, KeyError):
            raise HTTPException(500, "无法解密本地配置，请检查 Windows 用户和配置文件。原文件未改动。") from None

    def _write(self, data):
        tmp = None
        try:
            if not data["profiles"]:
                self.path.unlink(missing_ok=True)
                return
            encrypted = _dpapi(json.dumps(data, ensure_ascii=False).encode(), protect=True)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as f:
                tmp = Path(f.name)
                f.write(encrypted)
            tmp.replace(self.path)
        except OSError:
            raise HTTPException(500, "无法保存模型配置，请检查本地目录权限。") from None
        finally:
            if tmp:
                tmp.unlink(missing_ok=True)

    def key(self, payload, url):
        if payload.get("use_saved"):
            with self.lock:
                record = self._load()["profiles"].get(payload.get("id"))
            if not record or record["base"] != url:
                raise HTTPException(409, "配置已删除或地址已改变，请重新选择配置或输入密钥。")
            return record["key"]
        key = payload.get("key", "").strip()
        if len(key) > 4096 or not all(32 < ord(c) < 127 for c in key):
            raise HTTPException(400, "请检查 API Key 格式。")
        return key

    def update(self, payload, endpoint):
        action = payload.get("action", "list")
        with self.lock:
            state = self._load()
            items = state["profiles"]
            uid = payload.get("id")
            if uid and uid not in items:
                raise HTTPException(409, "配置已被删除，请刷新重试。")
            if action == "save":
                url = endpoint(payload["base"].strip())
                model = payload["model"].strip()
                name = payload.get("name", "").strip() or model
                if not model or len(model) > 200 or len(name) > 200:
                    raise HTTPException(400, "请填写模型名称，配置名和模型名不能超过 200 字符。")
                key = self.key(payload, url)
                uid = uid or uuid.uuid4().hex
                items[uid] = dict(base=url, model=model, name=name, key=key)
                state["active"] = uid
            elif action == "delete" and uid:
                del items[uid]
                if state["active"] == uid:
                    state["active"] = None
            elif action == "clear":
                items.clear()
                state["active"] = None
            elif action != "list":
                raise HTTPException(400, "无效配置操作。")
            if action != "list":
                self._write(state)
            return {"active": state["active"], "profiles": [
                dict(id=k, name=v["name"], base=v["base"], model=v["model"], has_key=bool(v["key"]))
                for k, v in items.items()
            ]}
