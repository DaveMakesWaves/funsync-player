"""HereSphere gets each video's own tags (Xai, Discord #feature-requests,
2026-12-04: "HereSphere: tags"; 2026-12-10).

/heresphere/{id} and /heresphere/scan used to send only Studio (the source),
"Feature:Is scripted", categories and playlists. They now also send the
desktop's merged tag slice (the one the phone's Tags filter uses):
performers as Talent, studios as Studio, creators as Creator, the rest as
Tag. Both routes share _library_tags, so they cannot disagree.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from routes.media import register_videos, register_tags  # noqa: E402
from routes.vr_api import _library_tags  # noqa: E402

PATH = "C:\\Lib\\Scene.mp4"


def setup_function():
    register_videos([{"path": PATH, "name": "Scene.mp4", "funscriptPath": "C:\\Lib\\Scene.funscript", "hasFunscript": True, "sourceName": "Lib"}])


def teardown_function():
    register_tags({})
    register_videos([])


def _names(video=None):
    return [t["name"] for t in _library_tags(video or {"path": PATH, "sourceName": "Lib", "hasFunscript": True})]


def test_the_videos_own_tags_by_group():
    register_tags({PATH: [
        {"key": "performer:jane-doe", "facet": "performer", "label": "Jane Doe"},
        {"key": "studio:acme", "facet": "studio", "label": "Acme"},
        {"key": "creator:scripter", "facet": "creator", "label": "Scripter"},
        {"key": "content:pov", "facet": "content", "label": "pov"},
        {"key": "length:10-25", "facet": "length", "label": "10-25"},
    ]})
    names = _names()
    assert names[:2] == ["Source:Lib", "Feature:Is scripted"]
    assert "Talent:Jane Doe" in names
    assert "Studio:Acme" in names
    assert "Creator:Scripter" in names
    assert "Tag:pov" in names
    assert "Tag:10-25" in names


def test_no_tags_sent_for_a_video_without_any():
    register_tags({})
    assert _names() == ["Source:Lib", "Feature:Is scripted"]


# Test run 2026-12-18 T8 (Dave's choice A): the source folder went as
# `Studio:<source>`, so a video with a real studio had two Studio tags and
# HereSphere's Studio filter mixed folder names with studios. The source is
# its own group now; Studio holds only real studios.
def test_the_source_is_its_own_group_and_studio_only_real_studios():
    register_tags({PATH: [{"key": "studio:acme", "facet": "studio", "label": "Acme"}]})
    names = _names()
    assert "Source:Lib" in names
    assert [n for n in names if n.startswith("Studio:")] == ["Studio:Acme"]


def test_a_studio_named_like_the_source_is_still_a_studio():
    register_tags({PATH: [{"key": "studio:lib", "facet": "studio", "label": "Lib"}]})
    assert _names() == ["Source:Lib", "Feature:Is scripted", "Studio:Lib"]


def test_another_videos_tags_are_not_this_ones():
    register_tags({"C:\\Lib\\Other.mp4": [{"key": "content:pov", "facet": "content", "label": "pov"}]})
    assert "Tag:pov" not in _names()
