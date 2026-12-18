"""GET /api/media/tools (forum #479): can ffmpeg and ffprobe be run?

No Windows release up to v0.12.0 shipped ffmpeg, so every thumbnail and every
video's details failed in silence. The app asks this once at start-up and
warns when either is missing.
"""
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from httpx import AsyncClient, ASGITransport  # noqa: E402
from main import app  # noqa: E402
from services import ffmpeg as ffmpeg_service  # noqa: E402


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _client(host="127.0.0.1"):
    return AsyncClient(transport=ASGITransport(app=app, client=(host, 50000)), base_url="http://127.0.0.1:5123")


def _bins(ffmpeg, ffprobe, ffmpeg_on_disk, ffprobe_on_disk):
    return lambda: {"ffmpeg": ffmpeg, "ffprobe": ffprobe, "ffmpeg_bundled": ffmpeg_on_disk,
                    "ffprobe_bundled": ffprobe_on_disk, "frozen": True}


def test_found_on_disk_both_run(monkeypatch):
    monkeypatch.setattr(ffmpeg_service, "describe_binaries", _bins("C:/F/ffmpeg/ffmpeg.exe", "C:/F/ffmpeg/ffprobe.exe", True, True))
    monkeypatch.setattr("shutil.which", lambda name: None)
    assert ffmpeg_service.tools_available() == {"ffmpeg": True, "ffprobe": True, "bundled": True}


def test_on_path_only_both_run_but_not_bundled(monkeypatch):
    monkeypatch.setattr(ffmpeg_service, "describe_binaries", _bins("ffmpeg", "ffprobe", False, False))
    monkeypatch.setattr("shutil.which", lambda name: f"C:/Tools/{name}.exe")
    assert ffmpeg_service.tools_available() == {"ffmpeg": True, "ffprobe": True, "bundled": False}


def test_missing_everywhere_is_said(monkeypatch):
    monkeypatch.setattr(ffmpeg_service, "describe_binaries", _bins("ffmpeg", "ffprobe", False, False))
    monkeypatch.setattr("shutil.which", lambda name: None)
    assert ffmpeg_service.tools_available() == {"ffmpeg": False, "ffprobe": False, "bundled": False}


def test_one_missing(monkeypatch):
    monkeypatch.setattr(ffmpeg_service, "describe_binaries", _bins("C:/F/ffmpeg/ffmpeg.exe", "ffprobe", True, False))
    monkeypatch.setattr("shutil.which", lambda name: None)
    assert ffmpeg_service.tools_available() == {"ffmpeg": True, "ffprobe": False, "bundled": False}


@pytest.mark.anyio
async def test_the_route_answers_the_desktop(monkeypatch):
    monkeypatch.setattr(ffmpeg_service, "describe_binaries", _bins("ffmpeg", "ffprobe", False, False))
    monkeypatch.setattr("shutil.which", lambda name: None)
    async with _client() as c:
        r = await c.get("/api/media/tools")
    assert r.status_code == 200
    assert r.json() == {"ffmpeg": False, "ffprobe": False, "bundled": False}


@pytest.mark.anyio
async def test_the_route_is_desktop_only():
    async with _client("192.168.1.50") as c:
        r = await c.get("/api/media/tools")
    assert r.status_code == 403
