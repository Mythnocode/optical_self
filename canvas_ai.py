"""OpenAI-compatible transport for the loopback canvas."""
import json
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, Request


def endpoint(url):
    try:
        parsed = urlsplit(url)
        host = parsed.hostname
        port = parsed.port
    except ValueError:
        raise HTTPException(400, "API 地址格式错误") from None
    local = host in {"localhost", "127.0.0.1", "::1"}
    if (not host or port == 0 or parsed.username is not None or parsed.query or parsed.fragment
            or "\\" in url or any(c.isspace() for c in url)
            or parsed.scheme not in ({"https", "http"} if local else {"https"})):
        raise HTTPException(400, "请输入 HTTPS API 根地址。本机服务可用 HTTP。")
    return url.rstrip("/").removesuffix("/chat/completions")


def install(app, port, *, profile_path=None):
    from canvas_profiles import Profiles
    profiles = Profiles(profile_path)

    @app.post("/canvas-ai/{operation}", include_in_schema=False)
    async def ask(operation: str, request: Request):
        host = request.headers.get("host")
        if (host not in {f"127.0.0.1:{port}", f"localhost:{port}"}
                or request.headers.get("origin") != f"http://{host}"
                or request.headers.get("content-type", "").split(";")[0] != "application/json"):
            raise HTTPException(403, "仅允许本机画布调用")
        if operation not in {"models", "chat", "profiles"}:
            raise HTTPException(404)
        try:
            payload = await request.json()
            if operation == "profiles":
                return profiles.update(payload, endpoint)
            url = endpoint(payload["base"].strip())
            key = profiles.key(payload, url)
            headers = {"Authorization": "Bearer " + key} if key else {}
            body = None
            if operation == "chat":
                model = payload["model"].strip()
                messages = payload["messages"]
                if (not model or len(model) > 200 or not isinstance(messages, list)
                        or len(json.dumps(messages, ensure_ascii=False)) > 60000):
                    raise ValueError()
                body = {"model": model, "messages": messages, "stream": False}
        except (KeyError, TypeError, ValueError, AttributeError):
            raise HTTPException(400, "请检查模型、密钥及消息长度") from None
        try:
            async with httpx.AsyncClient(timeout=100, follow_redirects=False) as client:
                if body is None:
                    response = await client.get(url + "/models", headers=headers)
                else:
                    response = await client.post(url + "/chat/completions", headers=headers, json=body)
                response.raise_for_status()
                data = response.json()
                if body is None:
                    return {"models": [m["id"] for m in data["data"] if isinstance(m.get("id"), str)][:500]}
                content = data["choices"][0]["message"]["content"]
                if not isinstance(content, str) or not content.strip() or len(content) > 16000:
                    raise ValueError()
                return {"content": content.strip()}
        except httpx.HTTPStatusError as exc:
            raise HTTPException(502, f"模型服务返回 HTTP {exc.response.status_code}，请检查服务地址、密钥和模型权限。") from None
        except (httpx.HTTPError, httpx.InvalidURL):
            raise HTTPException(502, "模型服务连接失败或超时，请检查 API 地址和网络。") from None
        except (KeyError, IndexError, ValueError, TypeError, AttributeError):
            raise HTTPException(502, "模型返回格式不兼容，请选择支持 Chat Completions 的模型。") from None
