"""Locale endpoint for web-remote i18n.

The web remote (served at /remote/) needs to know which locale the
desktop is currently using so it can render the same language without
asking the user. The canonical store lives in electron-conf's
`config.json` written by the main process. The backend reads that file
on each request — cheap (file is small), avoids in-memory staleness
when the user switches language on the desktop.

Falls back to 'en' on any read error so the web remote always boots
even if config.json is missing (fresh install before any locale was
written), unreadable (locked / permission), or malformed.
"""

import json
import os
from fastapi import APIRouter

router = APIRouter()

# Set once at backend startup by main.py from the --user-data-dir argv.
# None until that wiring runs — the endpoint handles that case too.
_user_data_dir: str | None = None


def set_user_data_dir(path: str | None) -> None:
    """Called from main.py at startup with the value of --user-data-dir."""
    global _user_data_dir
    _user_data_dir = path


@router.get("/locale")
async def get_locale():
    """Return the locale AND theme the desktop is currently using.

    Shape: ``{"locale": "<code>", "theme": "dark"|"light"|"system",
    "style": "classic"|"modern"|"holiday", "snow": bool}``.
    The theme field was added 2026-08-04 (web-remote theme mirroring,
    SCOPE-web-remote-2.md F5), style and snow 2026-12-03 — older phone
    clients ignore them. Always
    returns 200; never raises. The web-remote treats any failure as
    'en' + dark.
    """
    # style / snow (2026-12-03, Dave: "make the web remote reflect the theme
    # set on desktop"): the desktop's Interface style (settings.player.uiStyle,
    # 'classic' when never set, as the desktop reads it) and Holiday's
    # "Falling snow" (player.holidaySnow, on unless set false).
    # searchTags (forum #486, 2026-12-04): the desktop's "Search also finds
    # tags" (settings.library.searchTags, off unless true), so the phone's
    # search matches tags exactly when the desktop's does.
    result = {"locale": "en", "theme": "dark", "style": "classic", "snow": True, "searchTags": False}
    if not _user_data_dir:
        return result
    config_path = os.path.join(_user_data_dir, "config.json")
    try:
        with open(config_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        player = data.get("settings", {}).get("player", {})
        locale = player.get("language")
        # Whitelist a sensible shape. Don't validate against the
        # supported-locales set here — the web-remote's i18n module
        # already falls back to English for any unknown bundle. Keeping
        # this lenient also means adding a new locale doesn't require
        # a backend code change.
        if isinstance(locale, str) and 2 <= len(locale) <= 8:
            result["locale"] = locale
        theme = player.get("theme")
        if theme in ("dark", "light", "system"):
            result["theme"] = theme
        style = player.get("uiStyle")
        if style in ("classic", "modern", "holiday"):
            result["style"] = style
        if player.get("holidaySnow") is False:
            result["snow"] = False
        library = data.get("settings", {}).get("library", {})
        if isinstance(library, dict) and library.get("searchTags") is True:
            result["searchTags"] = True
    except (OSError, json.JSONDecodeError, ValueError):
        pass
    return result
