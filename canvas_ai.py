"""OpenAI-compatible transport for the loopback canvas."""
import json
from urllib.parse import urlsplit

import httpx
import canvas_local as local
from fastapi import HTTPException, Request


def plan_schema():
    # Fixed schema: never forward a caller-supplied grammar to llama.cpp.
    seq = "count seed epochs"
    ga = seq + " population generations span surrogate"
    search = "model top budget span"
    fields = dict(bilstm_dataset="count seed", bilstm_train=seq, bilstm_predict=seq+" probe",
                  bilstm_ga=ga, bilstm_verify=ga, bilstm_experiment=ga+" probe",
                  fork="", radius="radius", simulate="", scan="lower upper points",
                  peak="lower upper points", dataset="count seed", train="", predict="probe",
                  shap="model", optimize=search, verify=search,
                  experiment="count seed "+search, arrange="", clear_canvas="",
                  ga_optimize=ga)
    variants = []
    for action, keys in fields.items():
        props = {"action": {"const": action}}
        for key in keys.split():
            props[key] = {"type": "number" if key in {"radius","probe","span","lower","upper"} else "integer"}
        variants.append(dict(type="object", properties=props, additionalProperties=False,
                             required=["action", "radius"] if action == "radius" else ["action"]))
    return dict(type="object", additionalProperties=False, required=["reply", "steps"],
                properties=dict(reply={"type": "string"},
                                steps=dict(type="array", items={"anyOf": variants})))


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
    llama = local.LocalModel()

    @app.post("/canvas-ai/{operation}", include_in_schema=False)
    async def ask(operation: str, request: Request):
        host = request.headers.get("host")
        if (host not in {f"127.0.0.1:{port}", f"localhost:{port}"}
                or request.headers.get("origin") != f"http://{host}"
                or request.headers.get("content-type", "").split(";")[0] != "application/json"):
            raise HTTPException(403, "仅允许本机画布调用")
        if operation not in {"models", "chat", "profiles", "local", "search"}:
            raise HTTPException(404)
        try:
            payload = await request.json()
            if operation == "profiles":
                return profiles.update(payload, endpoint)
            if operation == "local":
                return await llama.control(payload["action"], server=payload.get("server"),
                                           model=payload.get("model"), directory=payload.get("directory"))
            if operation == "search":
                return await local.search(payload["query"])
            local_model = payload.get("provider") in {"local", "gemma"}
            if local_model:
                if not llama.process or llama.process.poll() is not None:
                    await llama.control("start")
                url, key = local.BASE, llama.key
            else:
                url = endpoint(payload["base"].strip())
                key = profiles.key(payload, url)
            headers = {"Authorization": "Bearer " + key} if key else {}
            body = None
            if operation == "chat":
                model = (llama.model_id or "optical-local") if local_model else payload["model"].strip()
                messages = payload["messages"]
                if (not model or len(model) > 200 or not isinstance(messages, list)
                        or len(json.dumps(messages, ensure_ascii=False)) > 60000):
                    raise ValueError()
                body = {"model": model, "messages": messages, "stream": False}
                if local_model:
                    body.update(temperature=0, max_tokens=900)
                    if payload.get("plan"):
                        body["response_format"] = {"type": "json_object", "schema": plan_schema()}
        except (KeyError, TypeError, ValueError, AttributeError):
            raise HTTPException(400, "请检查模型、密钥及消息长度") from None
        try:
            async with httpx.AsyncClient(timeout=100, trust_env=not local_model, follow_redirects=False) as client:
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
