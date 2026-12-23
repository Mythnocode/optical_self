import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from canvas_ai import install


@pytest.fixture
def canvas(monkeypatch):
    requests = []

    def provider(request):
        requests.append(request)
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "test"}]})
        if request.url.path == "/v1/chat/completions":
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})
        return httpx.Response(401, text="secret")

    app = FastAPI()
    install(app, 8017)
    original = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(provider), **kw))
    origin = "http://127.0.0.1:8017"
    return TestClient(app, base_url=origin, headers={"Origin": origin}), requests


def test_provider_and_key_isolation(canvas):
    client, calls = canvas
    config = {"base": "https://example.org/v1/", "key": "secret", "model": "test", "messages": []}
    assert client.post("/canvas-ai/models", json=config).json() == {"models": ["test"]}
    assert client.post("/canvas-ai/chat", json=config).json() == {"content": "OK"}
    assert calls[1].headers["Authorization"] == "Bearer secret"
    assert b"secret" not in calls[1].content
    config.update(base="https://example.org/invalid")
    error = client.post("/canvas-ai/chat", json=config)
    assert error.status_code == 502 and "secret" not in error.text


def test_block_foreign_origins_and_unsafe_config(canvas):
    client, calls = canvas
    for bad in ["http://example.org", "https://user:secret@example.org", "https://example.org/?token=x"]:
        assert client.post("/canvas-ai/models", json={"base": bad}).status_code == 400
    assert client.post("/canvas-ai/models", json={"base": "https://example.org"},
                       headers={"Origin": "https://example.org"}).status_code == 403
    assert not calls
