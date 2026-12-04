"""Forum #486 (ZeroScripts; Dave 2026-12-04): "too fast for my device".

The speed probe also keeps each script's share of moving time faster than each
device's top speed (permille), and /speed-stats hands it to the desktop. The
JavaScript twin (renderer/js/device-fit.js overCapShares) answers the same
fixture: tests/fixtures/over-cap-parity.json.
"""
import json
import os

import pytest

from routes.media import (
    OVER_CAP_SPEEDS, _compute_over_cap, _is_over_cap, _carry_speed_stats,
    register_videos, get_video_registry, _path_to_id,
)

@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture
async def client():
    from httpx import ASGITransport, AsyncClient
    from main import app
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://127.0.0.1:5123") as c:  # the desktop's Host (FT-009 gate)
        yield c


FIXTURE = os.path.join(os.path.dirname(__file__), "..", "..", "tests", "fixtures", "over-cap-parity.json")


def _cases():
    with open(FIXTURE, encoding="utf-8") as f:
        return json.load(f)["cases"]


@pytest.mark.parametrize("case", _cases(), ids=lambda c: c["name"])
def test_matches_the_javascript_twin(case):
    assert _compute_over_cap(case["actions"]) == case["expect"]


def test_the_speeds_are_the_devices_tops():
    # Handy 2, Handy 2 Pro, Handy 1, Handy 2 Pro overclocked (device-speed-caps.js).
    assert OVER_CAP_SPEEDS == (320, 360, 364, 640)


def test_junk_actions_are_skipped_not_fatal():
    assert _compute_over_cap(None) == {"320": 0, "360": 0, "364": 0, "640": 0}
    assert _compute_over_cap([{"at": "x", "pos": 0}, {"at": 1, "pos": 1}, "nope"]) == {"320": 0, "360": 0, "364": 0, "640": 0}


def test_is_over_cap():
    assert _is_over_cap({"320": 0, "360": 1, "364": 2, "640": 0})
    assert not _is_over_cap({"320": 0})
    assert not _is_over_cap({"320": -1, "360": 0, "364": 0, "640": 0})
    assert not _is_over_cap({"320": True, "360": 0, "364": 0, "640": 0})
    assert not _is_over_cap(None)


def test_a_re_registration_keeps_the_shares_for_the_same_script():
    shares = {"320": 5, "360": 2, "364": 2, "640": 0}
    new = {"funscriptPath": "C:/a.funscript", "avgSpeed": 200, "maxSpeed": 400}
    _carry_speed_stats(new, {"funscriptPath": "C:/a.funscript", "avgSpeed": 200, "maxSpeed": 400, "overCap": shares})
    assert new["overCap"] == shares
    other = {"funscriptPath": "C:/b.funscript"}
    _carry_speed_stats(other, {"funscriptPath": "C:/a.funscript", "overCap": shares})
    assert "overCap" not in other


def _write_script(path, actions):
    path.write_text(json.dumps({"version": "1.0", "actions": actions}), encoding="utf-8")
    return str(path)


@pytest.mark.anyio
async def test_the_probe_computes_them_and_speed_stats_hands_them_over(client, tmp_path, monkeypatch):
    import routes.media as media
    monkeypatch.setattr(media, "_queue_speed_probes", lambda: None)
    monkeypatch.setattr(media, "_queue_duration_probes", lambda: None)
    # 0 -> 100 in 250 ms (400 u/s), back in 1000 ms (100 u/s): a fifth of moving time over 320.
    fs_path = _write_script(tmp_path / "Fast.funscript", [{"at": 0, "pos": 0}, {"at": 250, "pos": 100}, {"at": 1250, "pos": 0}])
    video_path = str(tmp_path / "Fast.mp4")
    register_videos([{"path": video_path, "name": "Fast.mp4", "funscriptPath": fs_path}])
    vid_id = _path_to_id(video_path)

    media._speed_probe_worker([(vid_id, fs_path)])

    assert get_video_registry()[vid_id]["overCap"] == {"320": 200, "360": 200, "364": 200, "640": 0}
    stats = (await client.get("/api/media/speed-stats")).json()
    assert stats[fs_path] == {"avgSpeed": 250, "maxSpeed": 400, "overCap": {"320": 200, "360": 200, "364": 200, "640": 0}}


def test_a_script_with_cached_speeds_is_not_read_at_start_up_for_its_shares(tmp_path, monkeypatch):
    """Start-up stays as it was: a script whose speeds the desktop cached is
    not probed (no extra read for the shares)."""
    import threading
    import routes.media as media
    queued = []
    monkeypatch.setattr(media, "_queue_duration_probes", lambda: None)
    monkeypatch.setattr(media, "_speed_probe_inflight", set())

    class _NoThread:
        def __init__(self, target=None, args=(), daemon=None):
            queued.extend(args[0])

        def start(self):
            pass

    monkeypatch.setattr(threading, "Thread", _NoThread)
    old = _write_script(tmp_path / "Old.funscript", [{"at": 0, "pos": 0}, {"at": 400, "pos": 100}])
    register_videos([
        {"path": str(tmp_path / "Old.mp4"), "name": "Old.mp4", "funscriptPath": old, "avgSpeed": 250, "maxSpeed": 250},
    ])
    assert [p for vid, p in queued if vid is not None] == []


@pytest.mark.anyio
async def test_the_filter_asks_for_the_shares_and_only_they_are_written(client, tmp_path, monkeypatch):
    """POST /speed-shares (the desktop's "Device speed" filter turned on):
    the scripts without shares are read for them; their cached speeds are
    left as they are; /speed-stats then hands the shares over."""
    import threading
    import routes.media as media
    monkeypatch.setattr(media, "_queue_speed_probes", lambda: None)
    monkeypatch.setattr(media, "_queue_duration_probes", lambda: None)
    monkeypatch.setattr(media, "_shares_running", False)
    runs = []

    class _Inline:
        def __init__(self, target=None, args=(), daemon=None):
            self.target, self.args = target, args

        def start(self):
            runs.append(len(self.args[0]))
            self.target(*self.args)

    monkeypatch.setattr(threading, "Thread", _Inline)
    fast = _write_script(tmp_path / "Fast.funscript", [{"at": 0, "pos": 0}, {"at": 250, "pos": 100}, {"at": 1250, "pos": 0}])
    done = _write_script(tmp_path / "Done.funscript", [{"at": 0, "pos": 0}, {"at": 400, "pos": 100}])
    known = {"320": 0, "360": 0, "364": 0, "640": 0}
    register_videos([
        {"path": str(tmp_path / "Fast.mp4"), "name": "Fast.mp4", "funscriptPath": fast, "avgSpeed": 11, "maxSpeed": 22},
        {"path": str(tmp_path / "Done.mp4"), "name": "Done.mp4", "funscriptPath": done, "avgSpeed": 250, "maxSpeed": 250, "overCap": known},
    ])
    res = await client.post("/api/media/speed-shares", headers={"Host": "127.0.0.1:5123"})
    assert res.status_code == 200
    assert res.json()["queued"] == 1
    assert runs == [1]
    entry = get_video_registry()[_path_to_id(str(tmp_path / "Fast.mp4"))]
    assert entry["overCap"] == {"320": 200, "360": 200, "364": 200, "640": 0}
    assert (entry["avgSpeed"], entry["maxSpeed"]) == (11, 22)
    stats = (await client.get("/api/media/speed-stats")).json()
    assert stats[fast]["overCap"] == {"320": 200, "360": 200, "364": 200, "640": 0}
    again = await client.post("/api/media/speed-shares")
    assert again.json()["queued"] == 0
