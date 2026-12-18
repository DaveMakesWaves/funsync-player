"""The phone's sorts and filters that need more than the name (2026-12-10).

Most Played (times played), Added to library (first seen), Last updated, the
EroScripts post filter and the Device speed filter: /api/remote/videos carries
what the desktop sent for each (playCount, addedAt, updatedAt, hasPost,
overCap), cleaned; POST /api/remote/speed-shares asks for the device-speed
shares as the desktop's own filter does, and takes nothing from the caller.
"""
import pytest
from httpx import AsyncClient, ASGITransport

from main import app
from routes import media as media_routes
from routes.media import register_videos


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _client(host="127.0.0.1"):
    return AsyncClient(transport=ASGITransport(app=app, client=(host, 50000)), base_url="http://127.0.0.1:5123")


SHARES = {"320": 120, "360": 80, "364": 77, "640": 0}


@pytest.fixture(autouse=True)
def registry():
    register_videos([
        {"path": "C:\\V\\Played.mp4", "name": "Played.mp4", "funscriptPath": "C:\\V\\Played.funscript", "hasFunscript": True,
         "playCount": 7, "addedAt": 1796900000000, "updatedAt": 1796950000000, "hasPost": True, "overCap": SHARES},
        {"path": "C:\\V\\Fresh.mp4", "name": "Fresh.mp4", "hasFunscript": False},
        {"path": "C:\\V\\Junk.mp4", "name": "Junk.mp4", "funscriptPath": "C:\\V\\Junk.funscript", "hasFunscript": True,
         "playCount": "lots", "addedAt": -5, "updatedAt": True, "hasPost": "yes", "overCap": {"320": 5}},
    ])
    yield
    register_videos([])


@pytest.mark.anyio
async def test_the_list_carries_the_new_fields():
    async with _client() as c:
        videos = {v["name"]: v for v in (await c.get("/api/remote/videos")).json()["videos"]}
    p = videos["Played"]
    assert (p["playCount"], p["addedAt"], p["updatedAt"], p["hasPost"], p["overCap"]) == (7, 1796900000000, 1796950000000, True, SHARES)
    f = videos["Fresh"]
    assert (f["playCount"], f["addedAt"], f["updatedAt"], f["hasPost"], f["overCap"]) == (0, 0, 0, False, None)


@pytest.mark.anyio
async def test_junk_from_the_desktop_reads_as_unknown():
    async with _client() as c:
        videos = {v["name"]: v for v in (await c.get("/api/remote/videos")).json()["videos"]}
    j = videos["Junk"]
    assert (j["playCount"], j["addedAt"], j["updatedAt"], j["hasPost"], j["overCap"]) == (0, 0, 0, False, None)


@pytest.mark.anyio
async def test_the_phone_on_the_lan_can_ask_for_the_shares(monkeypatch):
    asked = []
    monkeypatch.setattr("routes.remote.request_speed_shares", lambda: asked.append(1) or {"queued": 1, "running": True})
    async with _client("192.168.1.50") as c:
        r = await c.post("/api/remote/speed-shares", json={"path": "C:\\Windows\\win.ini"})
    assert r.status_code == 200
    assert r.json() == {"queued": 1, "running": True}
    assert asked == [1]


@pytest.mark.anyio
async def test_the_shares_pass_only_reads_registered_scripts(monkeypatch):
    started = []
    monkeypatch.setattr(media_routes, "_shares_running", False)
    monkeypatch.setattr("threading.Thread", lambda target, args, daemon: type("T", (), {"start": lambda self: started.append(args[0])})())
    async with _client("192.168.1.50") as c:
        r = await c.post("/api/remote/speed-shares")
    assert r.status_code == 200
    # Junk's overCap is not whole, so it is queued; Played already has shares; Fresh has no script.
    assert [p for (_id, p) in started[0]] == ["C:\\V\\Junk.funscript"]
    monkeypatch.setattr(media_routes, "_shares_running", False)
