import os
import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from canvas_ai import install


@pytest.fixture
def canvas(monkeypatch, tmp_path):
    requests = []

    def provider(request):
        requests.append(request)
        if request.url.path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "test"}]})
        if request.url.path == "/v1/chat/completions":
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})
        return httpx.Response(401, text="secret")

    app = FastAPI()
    install(app, 8017, profile_path=tmp_path / "profiles.dat")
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


@pytest.mark.skipif(os.name != "nt", reason="Windows DPAPI")
def test_encrypted_profiles_and_endpoint_binding(canvas, tmp_path):
    client, calls = canvas
    path = tmp_path / "profiles.dat"

    def update(action, **kwargs):
        response = client.post("/canvas-ai/profiles", json=dict(action=action, **kwargs))
        assert response.status_code == 200
        assert "sample-key" not in response.text
        return response.json()

    params = {"base": "https://example.org/v1", "model": "model-X"}
    first = update("save", **params, name="one", key="sample-key-1")["active"]
    second = update("save", **params, name="two", key="sample-key-2")["active"]
    assert first != second
    assert all(value not in path.read_bytes() for value in (b"sample-key", b"example.org", b"model-X"))
    assert len(update("list")["profiles"]) == 2
    saved = dict(**params, id=first, use_saved=True)
    assert update("save", **saved, name="updated")["active"] == first
    assert client.post("/canvas-ai/models", json=saved).status_code == 200
    assert calls[-1].headers["Authorization"] == "Bearer sample-key-1"
    assert client.post("/canvas-ai/models", json={**saved, "base": "https://other.example/v1"}).status_code == 409
    assert len(calls) == 1
    assert update("delete", id=second)["active"] == first
    assert not update("clear")["profiles"]
    assert not path.exists()


@pytest.mark.skipif(os.name != "nt", reason="Windows DPAPI")
def test_unreadable_file_is_never_overwritten(canvas, tmp_path):
    client, _ = canvas
    path = tmp_path / "profiles.dat"
    path.write_bytes(b"broken")
    assert client.post("/canvas-ai/profiles", json={"action": "save"}).status_code == 500
    assert path.read_bytes() == b"broken"


def test_local_model_does_not_forward_cloud_credentials(canvas, monkeypatch):
    from canvas_local import LocalModel
    async def fake_start(self, action):
        self.key = "local-test"
    monkeypatch.setattr(LocalModel, "control", fake_start)
    client, calls = canvas
    data = dict(provider="gemma", key="cloud", base="https://example.org", messages=[], plan=True)
    assert client.post("/canvas-ai/chat", json=data).status_code == 200
    assert str(calls[0].url) == "http://127.0.0.1:18081/v1/chat/completions"
    assert calls[0].headers["authorization"] == "Bearer local-test"
    assert b"cloud" not in calls[0].content


def test_search_isolation(canvas):
    client, calls = canvas
    for op in ("search", "local"):
        assert client.post("/canvas-ai/" + op, json={}, headers={"Origin": "https://example.org"}).status_code == 403
    assert client.post("/canvas-ai/search", json={"query": " "}).status_code == 400
    client.post("/canvas-ai/search", json={"query": "optics", "key": "secret"})
    assert calls[0].url.host == "cn.bing.com"
    assert "authorization" not in calls[0].headers
    assert "secret" not in str(calls[0].url)
