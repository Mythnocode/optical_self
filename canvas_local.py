"""Optional local CUDA model and read-only web search."""
import asyncio
import atexit
import json
import os
from pathlib import Path
import secrets
import subprocess
import shutil
from urllib.parse import urlsplit
from xml.etree import ElementTree

import httpx
from fastapi import HTTPException

BASE = "http://127.0.0.1:18081/v1"
HOME = Path(os.getenv("LOCALAPPDATA", Path.home())) / "OpticalCanvas"
ROOT = Path(__file__).resolve().parent
CONFIG = HOME / "llama.json"


def bundled_servers():
    found = []
    for name in ("llama-server.exe", "llama-server"):
        for path in (ROOT / "llama" / name, HOME / "llama" / name):
            if path.is_file() and str(path) not in found:
                found.append(str(path))
        path = shutil.which(name)
        if path and path not in found:
            found.append(path)
    return found


def model_files(directory=None):
    roots = []
    if directory:
        root = Path(directory).expanduser()
        if not root.is_dir():
            raise HTTPException(400, "模型目录不存在。")
        roots.append(root)
    roots += [HOME / "models", ROOT / "models", ROOT / "llama" / "models"]
    result = []
    seen = set()
    for root in roots:
        if not root.is_dir():
            continue
        for path in root.rglob("*.gguf"):
            if path.is_file() and str(path.resolve()) not in seen:
                seen.add(str(path.resolve()))
                result.append(str(path.resolve()))
            if len(result) >= 500:
                return sorted(result, key=str.casefold)
    return sorted(result, key=str.casefold)


def build_command(exe, model, *, cuda=True):
    args = [
        str(exe), "-m", str(model), "-ngl", "99" if cuda else "0",
        "-c", "8192", "-np", "1", "--host", "127.0.0.1", "--port", "18081",
        "--alias", "optical-local", "--reasoning", "off", "--jinja", "--no-webui",
        "--no-slots", "--no-mmproj",
    ]
    if cuda:
        args += ["-fa", "on", "--device", "CUDA0"]
    return args


class LocalModel:
    def __init__(self):
        self.lock = asyncio.Lock()
        self.process = None
        self.key = None
        self.model_id = None
        self.server_path = None
        self.model_path = None
        atexit.register(self.stop)

    def stop(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)
        self.process = self.key = self.model_id = self.server_path = self.model_path = None

    def _spawn(self, exe, model, *, cuda):
        env = dict(os.environ)
        env["PATH"] = str(exe.parent) + os.pathsep + env.get("PATH", "")
        env["LLAMA_API_KEY"] = self.key
        log_path = HOME / "llama.log"
        log = log_path.open("wb" if cuda else "ab")
        try:
            return subprocess.Popen(
                build_command(exe, model, cuda=cuda), cwd=exe.parent,
                stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        finally:
            log.close()

    async def _wait_ready(self, model, timeout_s):
        async with httpx.AsyncClient(trust_env=False, timeout=1) as client:
            deadline = asyncio.get_running_loop().time() + timeout_s
            while asyncio.get_running_loop().time() < deadline:
                await asyncio.sleep(0.5)
                if self.process.poll() is not None:
                    return False
                try:
                    r = await client.get(BASE + "/models", headers={"Authorization": "Bearer " + self.key})
                    if r.is_success and self.process.poll() is None:
                        data = r.json().get("data", [])
                        self.model_id = data[0].get("id") if data else model.stem
                        return True
                except httpx.HTTPError:
                    pass
        return False

    def status(self):
        cfg = {}
        try:
            cfg = json.loads(CONFIG.read_text("utf-8-sig"))
        except (FileNotFoundError, OSError, ValueError):
            pass
        return {"running": bool(self.process and self.process.poll() is None),
                "server": str(self.server_path or cfg.get("server", "")),
                "model": str(self.model_path or cfg.get("model", "")),
                "model_id": self.model_id or "", "servers": bundled_servers(),
                "models": model_files()}

    async def control(self, action, *, server=None, model=None, directory=None):
        async with self.lock:
            if action == "list":
                data = self.status()
                if directory:
                    data["models"] = model_files(directory)
                return data
            if action == "stop":
                self.stop()
                return self.status()
            if action not in {"start", "configure"}:
                raise ValueError()
            try:
                try:
                    cfg = json.loads(CONFIG.read_text("utf-8-sig"))
                except FileNotFoundError:
                    cfg = {}
                exe = Path(server or cfg.get("server")).expanduser().resolve()
                model = Path(model or cfg.get("model")).expanduser().resolve()
                if not all(p.is_absolute() and p.is_file() for p in (exe, model)):
                    raise OSError()
                if model.suffix.lower() != ".gguf":
                    raise OSError()
                HOME.mkdir(parents=True, exist_ok=True)
                tmp = CONFIG.with_suffix(".tmp")
                tmp.write_text(json.dumps({"server":str(exe),"model":str(model)}), "utf8")
                tmp.replace(CONFIG)
                if action == "configure":
                    return {**self.status(), "server":str(exe), "model":str(model)}
                if self.process and self.process.poll() is None:
                    if self.server_path == exe and self.model_path == model:
                        return self.status()
                    self.stop()
                self.key = secrets.token_urlsafe(32)
                self.server_path, self.model_path = exe, model
            except (OSError, ValueError, KeyError, TypeError):
                raise HTTPException(400, "请检查本机 OpticalCanvas/llama.json 中的程序和模型路径。") from None
            try:
                self.process = self._spawn(exe, model, cuda=True)
                if await self._wait_ready(model, 30):
                    return self.status()
                self.stop()
                self.key = secrets.token_urlsafe(32)
                self.server_path, self.model_path = exe, model
                self.process = self._spawn(exe, model, cuda=False)
                if await self._wait_ready(model, 50):
                    return self.status()
                raise HTTPException(503, "llama.cpp 启动失败，请检查显存、18081 端口和 OpticalCanvas/llama.log。")
            except BaseException:
                self.stop()
                raise


async def search(query):
    if not isinstance(query, str) or not 0 < len(query.strip()) <= 240:
        raise HTTPException(400, "请输入 1–240 字的搜索词。")
    try:
        async with httpx.AsyncClient(timeout=12) as client:
            response = await client.get("https://cn.bing.com/search", params={"format": "rss", "q": query})
            response.raise_for_status()
            items = ElementTree.fromstring(response.content).findall("./channel/item")
            results = []
            for item in items:
                url = item.findtext("link") or ""
                parsed = urlsplit(url)
                if parsed.scheme in ("https", "http") and parsed.hostname and not parsed.username:
                    results.append(dict(url=url, title=(item.findtext("title") or parsed.hostname)[:160],
                                        snippet=(item.findtext("description") or "")[:400]))
            if results:
                return {"results": results[:5]}
    except (httpx.HTTPError, ElementTree.ParseError, ValueError):
        pass
    raise HTTPException(502, "搜索服务暂时不可用或无结果，请换关键词重试。")



