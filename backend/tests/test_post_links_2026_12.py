"""EroScripts tab links (2026-12-10).

- Pixeldrain FOLDER links ("/d/ID"): post 346359 linked one holding three
  videos, each beside its script; the tab said there was no video.
- A tube site's preview clip (post 102650 linked a Pornhub GIF .webm) is not
  the post's video.
- A removed FapTap video still answers FapTap's API with its name; it is
  dead (`is_softdeleted`, and its page is 404).

The folder answer below is the shape Pixeldrain's filesystem API gave for
post 346359's folder on 2026-12-10 (names and sizes as recorded).
"""
import os
import sys
import time

import httpx
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from services import video_downloader as vd  # noqa: E402


def _manager(handler):
    return vd.DownloadManager(client_factory=lambda: httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True))


def _wait(manager, job_id, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        job = manager.get(job_id)
        if job.status in ("done", "error", "cancelled"):
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def _child(folder, name, size, kind="file"):
    return {"type": kind, "path": f"/{folder}/{name}", "name": name, "file_size": size}


FOLDER = {
    "path": [{"type": "dir", "path": "/GSZyvpeV", "name": "Brandy Renee", "id": "GSZyvpeV", "file_size": 0}],
    "base_index": 0,
    "children": [
        _child("GSZyvpeV", ".search_index.gz", 132),
        _child("GSZyvpeV", "Naughty Nurse Riding Her Patient.funscript", 37367),
        _child("GSZyvpeV", "Naughty Nurse Riding Her Patient.mp4", 92344270),
        _child("GSZyvpeV", "Nurse Brandy Double Feature - Cropped.funscript", 57138),
        _child("GSZyvpeV", "Nurse Brandy Double Feature - Cropped.mp4", 163762866),
        _child("GSZyvpeV", "Nurse Brandy Double Feature.funscript", 57138),
        _child("GSZyvpeV", "Nurse Brandy Double Feature.mp4", 163793775),
        _child("GSZyvpeV", "Nurse Renee Pov.funscript", 19910),
        _child("GSZyvpeV", "Nurse Renee Pov.mp4", 54065814),
    ],
}


# --- classify ----------------------------------------------------------------

@pytest.mark.parametrize("url,kind,host,supported,folder", [
    ("https://pixeldrain.com/d/GSZyvpeV", "filehost", "pixeldrain", True, True),
    ("https://pixeldrain.com/d/GSZyvpeV/Sub%20Folder", "filehost", "pixeldrain", True, True),
    ("https://pixeldrain.net/d/GSZyvpeV/Nurse%20Renee%20Pov.mp4", "filehost", "pixeldrain", True, True),
    ("https://pixeldrain.com/u/abc123", "filehost", "pixeldrain", True, None),
    ("https://pixeldrain.com/l/n3Ux1WVT", "filehost", "pixeldrain", True, None),
])
def test_pixeldrain_folder_links_are_supported(url, kind, host, supported, folder):
    got = vd.classify(url)
    assert (got["kind"], got["host"], got["supported"], got.get("folder")) == (kind, host, supported, folder)


@pytest.mark.parametrize("url", [
    "https://dl.phncdn.com/pics/gifs/040/928/141/40928141a.webm",
    "https://ei.phncdn.com/pics/gifs/012/345/678/12345678a.webm",
    "https://di.phncdn.com/pics/thumbs/foo.mp4",
])
def test_a_tube_sites_preview_clip_is_not_a_video(url):
    got = vd.classify(url)
    assert got["kind"] == "preview"
    assert got["supported"] is False
    assert got["reason"] == "preview"


def test_an_ordinary_direct_link_is_still_a_video():
    assert vd.classify("https://ev.phncdn.com/videos/202301/01/123/720P_4000K_123.mp4")["kind"] == "direct"
    assert vd.classify("https://example.com/pics/clip.mp4")["kind"] == "direct"


# --- pick_by_hint ------------------------------------------------------------------

def test_a_video_named_exactly_like_the_script_comes_first():
    files = [{"name": n["name"], "size": n["file_size"]} for n in FOLDER["children"] if n["name"].endswith(".mp4")]
    pick = lambda hint: vd.pick_by_hint(files, hint)["name"]
    assert pick("Nurse Brandy Double Feature - Cropped.funscript") == "Nurse Brandy Double Feature - Cropped.mp4"
    assert pick("Nurse Brandy Double Feature.funscript") == "Nurse Brandy Double Feature.mp4"
    assert pick("nurse renee pov") == "Nurse Renee Pov.mp4"
    assert pick("Naughty Nurse Riding Her Patient") == "Naughty Nurse Riding Her Patient.mp4"
    assert pick("") == "Nurse Brandy Double Feature.mp4"           # no script name: the biggest


# --- the folder: check and download -----------------------------------------------------

def _folder_host(content: bytes, asked: list, answers=None):
    answers = answers if answers is not None else {"/api/filesystem/GSZyvpeV": FOLDER}

    def handler(req: httpx.Request):
        asked.append((req.url.path, req.url.query.decode()))
        if req.url.query.decode() == "stat" and req.url.path in answers:
            return httpx.Response(200, json=answers[req.url.path])
        if req.url.query.decode() == "attach" and req.url.path.startswith("/api/filesystem/GSZyvpeV/"):
            return httpx.Response(200, content=content, headers={"content-length": str(len(content))})
        return httpx.Response(404)
    return handler


def test_the_check_says_a_folder_with_videos_works_and_names_one():
    asked = []
    got = _manager(_folder_host(b"", asked)).check(["https://pixeldrain.com/d/GSZyvpeV"])[0]
    assert got["status"] == "ok"
    assert got["name"] == "Nurse Brandy Double Feature.mp4"
    assert got["size"] == 163793775
    assert ("/api/filesystem/GSZyvpeV", "stat") in asked


def test_the_check_says_a_gone_folder_or_one_without_a_video_is_dead():
    gone = _manager(_folder_host(b"", [], answers={})).check(["https://pixeldrain.com/d/Nope1234"])[0]
    assert gone["status"] == "dead"
    scripts_only = {"path": FOLDER["path"], "base_index": 0,
                    "children": [c for c in FOLDER["children"] if not c["name"].endswith(".mp4")]}
    empty = _manager(_folder_host(b"", [], answers={"/api/filesystem/GSZyvpeV": scripts_only})).check(["https://pixeldrain.com/d/GSZyvpeV"])[0]
    assert empty["status"] == "dead"


def test_the_check_on_a_host_error_is_unknown_never_dead():
    def handler(req):
        return httpx.Response(500)
    got = _manager(handler).check(["https://pixeldrain.com/d/GSZyvpeV"])[0]
    assert got["status"] == "unknown"


@pytest.mark.parametrize("hint,want", [
    ("Nurse Renee Pov.funscript", "Nurse Renee Pov.mp4"),
    ("Nurse Brandy Double Feature - Cropped.funscript", "Nurse Brandy Double Feature - Cropped.mp4"),
])
def test_a_folder_download_takes_the_video_named_like_the_chosen_script(tmp_path, hint, want):
    content = os.urandom(2 * vd.CHUNK + 55)
    asked = []
    m = _manager(_folder_host(content, asked))
    job = _wait(m, m.start("https://pixeldrain.com/d/GSZyvpeV", str(tmp_path), "Post title", hint=hint).id)
    assert job.status == "done", job.message
    assert (tmp_path / "Post title.mp4").read_bytes() == content
    fetched = [p for p, q in asked if q == "attach"]
    assert fetched == ["/api/filesystem/GSZyvpeV/" + want]        # httpx decodes %20 in .path


def test_a_link_to_one_file_inside_a_folder_takes_that_file(tmp_path):
    content = os.urandom(vd.CHUNK + 9)
    file_answer = {"path": [FOLDER["path"][0], {**_child("GSZyvpeV", "Nurse Renee Pov.mp4", len(content))}], "base_index": 1, "children": []}
    asked = []
    m = _manager(_folder_host(content, asked, answers={"/api/filesystem/GSZyvpeV/Nurse Renee Pov.mp4": file_answer}))
    job = _wait(m, m.start("https://pixeldrain.com/d/GSZyvpeV/Nurse%20Renee%20Pov.mp4", str(tmp_path), "Post", hint="Naughty Nurse Riding Her Patient").id)
    assert job.status == "done", job.message
    assert [p for p, q in asked if q == "attach"] == ["/api/filesystem/GSZyvpeV/Nurse Renee Pov.mp4"]


def test_a_folder_holding_only_sub_folders_looks_one_level_down(tmp_path):
    content = os.urandom(vd.CHUNK + 3)
    top = {"path": FOLDER["path"], "base_index": 0, "children": [_child("GSZyvpeV", "Part 1", 0, kind="dir"), _child("GSZyvpeV", "Part 2", 0, kind="dir")]}
    part2 = {"path": [FOLDER["path"][0], {"type": "dir", "path": "/GSZyvpeV/Part 2", "name": "Part 2"}], "base_index": 1,
             "children": [{"type": "file", "path": "/GSZyvpeV/Part 2/Scene Two.mp4", "name": "Scene Two.mp4", "file_size": len(content)}]}
    part1 = {"path": [FOLDER["path"][0], {"type": "dir", "path": "/GSZyvpeV/Part 1", "name": "Part 1"}], "base_index": 1,
             "children": [{"type": "file", "path": "/GSZyvpeV/Part 1/Scene One.mp4", "name": "Scene One.mp4", "file_size": len(content) + 1}]}
    asked = []
    answers = {"/api/filesystem/GSZyvpeV": top, "/api/filesystem/GSZyvpeV/Part 1": part1, "/api/filesystem/GSZyvpeV/Part 2": part2}
    m = _manager(_folder_host(content, asked, answers=answers))
    job = _wait(m, m.start("https://pixeldrain.com/d/GSZyvpeV", str(tmp_path), "Post", hint="Scene Two").id)
    assert job.status == "done", job.message
    assert [p for p, q in asked if q == "attach"] == ["/api/filesystem/GSZyvpeV/Part 2/Scene Two.mp4"]


def test_the_folder_address_encodes_each_part():
    assert vd.pixeldrain_fs_url("/GSZyvpeV/Nurse Renee Pov.mp4") == "https://pixeldrain.com/api/filesystem/GSZyvpeV/Nurse%20Renee%20Pov.mp4?attach"
    assert vd.pixeldrain_fs_url("/ID/a#b?c.mp4", attach=False) == "https://pixeldrain.com/api/filesystem/ID/a%23b%3Fc.mp4?stat"


# --- FapTap: a removed video -------------------------------------------------------------

def test_a_removed_faptap_video_is_dead_though_its_api_still_names_it():
    answers = {
        "/api/videos/1648335097318871042": {"data": {"id": "1648335097318871042", "name": "Removed one", "is_softdeleted": "1766002195",
                                                       "stream_url": "https://www.pornhub.com/view_video.php?viewkey=x", "stream_url_selfhosted": ""}},
        "/api/videos/2107858395183714305": {"data": {"id": "2107858395183714305", "name": "Live one", "is_softdeleted": "",
                                                       "stream_url_selfhosted": "844cbc83", "downloadable": True, "script": {"url": "s.csv"}}},
    }

    def handler(req):
        if req.url.path in answers:
            return httpx.Response(200, json=answers[req.url.path])
        return httpx.Response(404)

    got = _manager(handler).check(["https://faptap.net/v/1648335097318871042", "https://faptap.net/v/2107858395183714305"])
    assert [g["status"] for g in got] == ["dead", "ok"]


@pytest.mark.parametrize("value,removed", [
    ("1766002195", True), (1766002195, True), (True, True),
    ("", False), (None, False), ("0", False), (0, False), (False, False), ("null", False),
])
def test_faptap_removed_reads_the_field(value, removed):
    assert vd.faptap_removed({"is_softdeleted": value}) is removed
    assert vd.faptap_removed({}) is False
