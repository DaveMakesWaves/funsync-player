"""VR Content API — DeoVR and HereSphere compatible endpoints.

Serves FunSync's library in the JSON format that VR headset players expect.
DeoVR: GET /deovr (library), GET /deovr/{id} (scene detail)
HereSphere: GET /heresphere (library), GET /heresphere/{id} (scene detail)
"""

import asyncio
import json
import os
import re
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from starlette.responses import Response

from routes.media import (
    get_video_registry, _path_to_id, record_vr_activity,
    get_categories, get_video_categories, get_playlists,
    _regular_file_size, get_video_tags,
)
from services.network import get_local_ip

router = APIRouter()

# --- VR Format Detection ---
#
# Matching strategy mirrors renderer/js/vr-detect.js: any common separator
# (`_ - . space / \ [ ] ( )`) is accepted around tokens so we catch dot-separated,
# bracketed, and space-delimited filenames — not just underscore-delimited ones.

# Character class matching any common filename separator.
SEP = r'[_\-. /\\\[\]()]'

VR_PATTERNS = [
    # 360° patterns (must be checked before 180° to avoid false matches)
    (rf'(?:^|{SEP})360(?:x180)?{SEP}(?:3dh|sbs|LR)(?={SEP}|$)', 'sphere', 'sbs'),
    (rf'(?:^|{SEP})360(?:x180)?{SEP}(?:3dv|TB)(?={SEP}|$)', 'sphere', 'tb'),
    (rf'(?:^|{SEP})(?:mono360|360{SEP}mono|mono{SEP}360)(?={SEP}|$)', 'sphere', 'off'),
    # 180° TB (must be checked before generic 180° SBS). `TBF` / `OUF` are
    # the full-resolution top-bottom suffixes (HereSphere convention).
    (rf'(?:^|{SEP})(?:180(?:x180)?{SEP}(?:3dv|TBF|OUF|TB)|TB{SEP}180|3dv)(?={SEP}|$)', 'dome', 'tb'),
    # 180° mono — before 180° SBS, whose `180` used to take `X_180_mono`
    # first and serve a mono file as stereo (V61).
    (rf'(?:^|{SEP})(?:mono180|180{SEP}mono|mono{SEP}180)(?={SEP}|$)', 'dome', 'off'),
    # 180° SBS. `180` needs a stereo tag beside it (`180x180`, `_3dh`, `_LR`,
    # or a full-SBS suffix `_LRF` / `_SBSF` / `_fullsbs` / `_sbs_full`): a
    # bare `180` is not VR evidence on its own (see _BARE_180_RE).
    (rf'(?:^|{SEP})(?:180x180(?:{SEP}3dh)?(?:{SEP}LR)?|180{SEP}(?:3dh(?:{SEP}LR)?|LRF|LR|SBSF|fullsbs|sbs{SEP}full)|LR{SEP}180|3dh)(?={SEP}|$)', 'dome', 'sbs'),
    # Fisheye types
    (rf'(?:^|{SEP})MKX200(?={SEP}|$)', 'mkx200', 'sbs'),
    (rf'(?:^|{SEP})MKX220(?={SEP}|$)', 'mkx220', 'sbs'),
    (rf'(?:^|{SEP})RF52(?={SEP}|$)', 'rf52', 'sbs'),
    (rf'(?:^|{SEP})FISHEYE190(?={SEP}|$)', 'fisheye', 'sbs'),
    (rf'(?:^|{SEP})VRCA220(?={SEP}|$)', 'fisheye', 'sbs'),
    (rf'(?:^|{SEP})FB360(?={SEP}|$)', 'sphere', 'sbs'),
    (rf'(?:^|{SEP})EAC360(?={SEP}|$)', 'sphere', 'sbs'),
    # Generic SBS/TB/LR/3DH/3DV (no FOV specified — assume 180)
    (rf'(?:^|{SEP})sbs(?={SEP}|$)', 'dome', 'sbs'),
    (rf'(?:^|{SEP})(?:tb|ou)(?={SEP}|$)', 'dome', 'tb'),
    (rf'(?:^|{SEP})lr(?={SEP}|$)', 'dome', 'sbs'),
    (rf'(?:^|{SEP})3dh(?={SEP}|$)', 'dome', 'sbs'),
    (rf'(?:^|{SEP})3dv(?={SEP}|$)', 'dome', 'tb'),
]

# Japanese VR studio catalog prefixes with per-studio projection defaults.
# Value: (screenType, stereoMode) — fed directly into detect_vr_format return.
#
# Most modern FANZA/DMM studios shoot with fisheye lenses (~200° FOV, MKX200-like).
# Older or Western-style studios tend to use equirectangular 180° SBS.
# Mapping based on the dominant format each label ships on DMM/FANZA.
#
# screenType key:
#   'mkx200'  → fisheye 200° SBS (most modern Japanese VR)
#   'fisheye' → generic fisheye SBS
#   'dome'    → equirectangular 180° SBS
VR_STUDIO_FORMATS = {
    # --- Major FANZA labels (fisheye ~200°) ---
    'SIVR':    ('mkx200', 'sbs'),   # S1 VR
    'KAVR':    ('mkx200', 'sbs'),   # Kawaii VR
    'SAVR':    ('mkx200', 'sbs'),   # SOD Create VR
    'DSVR':    ('mkx200', 'sbs'),   # Deeps VR
    'PRVR':    ('mkx200', 'sbs'),   # Premium/Faleno VR
    'IPVR':    ('mkx200', 'sbs'),   # IdeaPocket VR
    'MDVR':    ('mkx200', 'sbs'),   # MOODYZ VR
    'WAVR':    ('mkx200', 'sbs'),   # Wanz Factory VR
    'NHVR':    ('mkx200', 'sbs'),   # Natural High VR
    'EBVR':    ('mkx200', 'sbs'),   # E-Body VR
    'HNVR':    ('mkx200', 'sbs'),   # HonNaka VR
    'MTVR':    ('mkx200', 'sbs'),   # Muteki VR
    'ATVR':    ('mkx200', 'sbs'),   # Attackers VR
    'EXVR':    ('mkx200', 'sbs'),   # EX VR
    'WPVR':    ('mkx200', 'sbs'),   # Waap VR
    'PXVR':    ('mkx200', 'sbs'),   # Pixel VR
    'TMAVR':   ('mkx200', 'sbs'),   # TMA VR
    'FSVR':    ('mkx200', 'sbs'),   # First Star VR
    'UNVR':    ('mkx200', 'sbs'),   # Unfinished VR
    'DOVR':    ('mkx200', 'sbs'),   # Dogma VR
    'JUVR':    ('mkx200', 'sbs'),   # S-Cute VR
    'MXVR':    ('mkx200', 'sbs'),   # MAX-A VR
    # --- KMP group (fisheye) ---
    'KMVR':    ('mkx200', 'sbs'),   # KMP VR
    'VRKM':    ('mkx200', 'sbs'),   # V&R KMP
    'BIKMVR':  ('mkx200', 'sbs'),   # BIK VR
    'CBIKMVR': ('mkx200', 'sbs'),   # CBIK VR
    'KIWVR':   ('mkx200', 'sbs'),   # Kawaii (alt)
    # --- Misc fisheye ---
    'VRSP':    ('mkx200', 'sbs'),   # VR SP
    'URVRSP':  ('mkx200', 'sbs'),   # URER VR SP
    'AVOPVR':  ('mkx200', 'sbs'),   # AVO Premium VR
    'GOPJ':    ('mkx200', 'sbs'),   # GO Pro Japan
    # --- Caribbean/older equirect ---
    'CJVR':    ('dome', 'sbs'),     # Caribbean VR — equirectangular 180°

    # --- Western studios — equirectangular 180° SBS (the vast majority) ---
    # Sourced from XBVR scraper definitions, SLR scene metadata, and
    # studio sample filenames. Most Western VR is shot equirect 180 SBS.
    'WANKZVR':          ('dome', 'sbs'),  # WankzVR
    'NAVR':             ('dome', 'sbs'),  # NaughtyAmericaVR
    'NAUGHTYAMERICAVR': ('dome', 'sbs'),
    'BADOINKVR':        ('dome', 'sbs'),  # BadoinkVR
    'BAVR':             ('dome', 'sbs'),
    'MILFVR':           ('dome', 'sbs'),  # MilfVR (Badoink network)
    'POVR':             ('dome', 'sbs'),  # POVR / POVRfilms
    'SINSVR':           ('dome', 'sbs'),  # SinsVR
    'REALJAMVR':        ('dome', 'sbs'),  # RealJamVR
    'RJVR':             ('dome', 'sbs'),
    'CZECHVR':          ('dome', 'sbs'),  # CzechVR
    'CZECHVRCASTING':   ('dome', 'sbs'),
    'CZECHVRFETISH':    ('dome', 'sbs'),
    'CZECHVRNETWORK':   ('dome', 'sbs'),
    'TMWVRNET':         ('dome', 'sbs'),  # TmwVRnet (TeenMegaWorld)
    'VIRTUALREALPORN':  ('dome', 'sbs'),  # VRP
    'VRP':              ('dome', 'sbs'),
    'LETHALHARDCOREVR': ('dome', 'sbs'),
    'LHVR':             ('dome', 'sbs'),
    'SLRORIGINALS':     ('dome', 'sbs'),  # SLR Originals
    'DARKROOMVR':       ('dome', 'sbs'),
    'SWEETLIFEVR':      ('dome', 'sbs'),
    'HOLOGIRLSVR':      ('dome', 'sbs'),
    'STASYQVR':         ('dome', 'sbs'),
    'VRALLURE':         ('dome', 'sbs'),
    'VRHUSH':           ('dome', 'sbs'),
    'GROOBYVR':         ('dome', 'sbs'),  # GroobyVR — trans
    'GROVR':            ('dome', 'sbs'),  # Alt Grooby code
    'KINKVR':           ('dome', 'sbs'),
    '18VR':             ('dome', 'sbs'),  # 18VR (Badoink network)
    'EVILANGELVR':      ('dome', 'sbs'),
    'EAVR':             ('dome', 'sbs'),
    'METAVERSEVR':      ('dome', 'sbs'),
    'ZEXYVR':           ('dome', 'sbs'),
    'REALHOTVR':        ('dome', 'sbs'),
    'VRLATINA':         ('dome', 'sbs'),
    'PORNHATVR':        ('dome', 'sbs'),
    'COSPLAYBABESVR':   ('dome', 'sbs'),
    'VRTRANSTASTY':     ('dome', 'sbs'),  # VRBangers trans brand

    # --- Western studios — migrated to fisheye (~190–200°) ---
    # VRBangers announced their fisheye migration in 2022; SLR/HereSphere
    # auto-detect MKX200 on newer VRB scenes.
    'VRBANGERS':        ('mkx200', 'sbs'),
    'VRB':              ('mkx200', 'sbs'),  # Primary VRBangers code
    'VRCONK':           ('mkx200', 'sbs'),  # VRBangers network brand

    # --- Rip-group / obfuscated codes sometimes applied to Western
    # equirect content (GroobyVR / VRBTrans / SLR bundles). Mapped to
    # dome based on user testing — if you see these misbehave in future
    # dumps, override via a manual association.
    'VRBTS':            ('dome', 'sbs'),
    'VRBTNS':           ('dome', 'sbs'),
    'VRBS':             ('dome', 'sbs'),
    'VRBANS':           ('dome', 'sbs'),
}

# VR resolution / projection tags (VR180, 8KVR, VR7K, 180VR, ...)
_VR_TAG_RE = re.compile(
    rf'(?:^|{SEP})(?:VR\d{{2,4}}|\d{{2,4}}VR|VR\d+K|\d+KVR)(?={SEP}|$)',
    re.IGNORECASE,
)

# Broad XXVR-### / VRXX-### fallback for unlisted studios (any separator).
_VR_STUDIO_RE = re.compile(
    rf'(?:^|{SEP})(?:[A-Z]{{1,8}}VR[A-Z]{{0,3}}|VR[A-Z]{{1,4}}){SEP}*\d{{2,5}}',
    re.IGNORECASE,
)

# Bare "VR" as its own whitespace/punctuation-delimited token.
_BARE_VR_RE = re.compile(
    rf'(?:^|{SEP})VR(?={SEP}|$)',
    re.IGNORECASE,
)

# A bare `180` token. On its own it is not evidence of VR: "Episode 180",
# "Top 180 Moments" and "Room 180" are flat, and renderer/js/vr-detect.js
# and the web remote never counted it, so the headset served those as a
# 180° stereo dome while the desktop's VR filter left them out (V61). On a
# file that IS VR by another signal ("Title VR 180", "SIVR-123 180", a
# manual 'vr' override, a VR-shaped frame) it still names the projection,
# a 180° dome, as it always did. See `_vr_projection`.
_BARE_180_RE = re.compile(rf'(?:^|{SEP})180(?={SEP}|$)', re.IGNORECASE)


def _stem(name):
    """`name` without its trailing extension, so regex anchors see the stem."""
    return re.sub(r'\.[^./\\]+$', '', name or '')


def _vr_projection(stem, screen_type, stereo_mode):
    """`(screenType, stereoMode, True)` for a file that is VR by a signal
    that names no projection: a studio code, a VR tag, a bare "VR", a manual
    'vr' override or VR-shaped dimensions. `screen_type` / `stereo_mode` are
    that signal's own default; a bare `180` in the name beats it and says
    180° dome, which is what such a file got before V61 (when the bare 180
    itself matched the 180° SBS pattern). Without this, a bare-180 file the
    user marked VR went to the headset as an MKX200 fisheye.
    """
    if _BARE_180_RE.search(stem):
        return 'dome', 'sbs', True
    return screen_type, stereo_mode, True

# Token split (for studio-prefix lookup). Strips all separators.
_SEP_SPLIT_RE = re.compile(rf'{SEP}+')

# Studio code fused to a number: "SIVR178" (no separator).
_STUDIO_COMBO_RE = re.compile(r'^([A-Z]{2,8})(\d{2,5})$')


def _dims_suggest_vr(width, height):
    """Conservative resolution/aspect fallback for untagged VR files.

    A stereoscopic 180°/360° master is a full frame ~2:1 (each eye is
    roughly 1:1, placed side-by-side = 2:1) and always high-resolution
    (VR masters are 4K–8K wide). Requiring BOTH a near-2:1 aspect and a
    high width keeps ordinary 2D content out:
      - 16:9  (1.78:1) — excluded by aspect
      - 2.35:1 cinemascope — excluded by aspect
      - a 2:1 but low-res clip — excluded by the width floor
    Community-reported: a user's VR files had no filename tokens (no
    180/SBS/studio code) so they were served flat and HereSphere played
    them in 2D. This catches that case without misfiring on 2D libraries.
    """
    try:
        w, h = int(width), int(height)
    except (TypeError, ValueError):
        return False
    if w <= 0 or h <= 0:
        return False
    aspect = w / h
    return w >= 3200 and 1.9 <= aspect <= 2.1


def detect_vr_format_for_video(video, dims=None):
    """Return `(screenType, stereoMode, is3d)` for a registered video dict.

    Wraps `detect_vr_format` to apply the per-video manual override
    (`video['manualVRType']`) before falling through to filename heuristics —
    matches the renderer-side precedence in `renderer/js/vr-detect.js`.

      - `manualVRType == 'flat'` forces `('flat', 'off', False)`.
      - `manualVRType == 'vr'`  uses the heuristic when it already names a
        projection; otherwise falls back to a sensible default
        (`mkx200` SBS, or a 180° dome when the name has a bare `180`) so
        HereSphere has a projection to play with.

    `dims` is an optional `(width, height)` tuple. When the filename names
    no projection AND the user hasn't overridden, a conservative
    resolution/aspect heuristic (`_dims_suggest_vr`) upgrades the video to
    VR SBS so an untagged VR master isn't served flat. Callers pass dims
    from cached ffprobe results — never triggering a probe just to group
    the library (see the library-listing loops, which use cached-only dims).

    "Names a projection" is `screenType != 'flat'`, not `is3d`: a mono
    file (`X_180_mono`, `X_mono360`) is VR with is3d False, and testing
    is3d sent a mono 360 with a 2:1 frame, or a mono 180 marked VR, to the
    headset as MKX200 side-by-side.
    """
    override = (video or {}).get('manualVRType')
    if override == 'flat':
        return 'flat', 'off', False

    name = (video or {}).get('name', '') or ''
    screen, stereo, is_3d = detect_vr_format(name)
    if screen != 'flat':
        return screen, stereo, is_3d

    # The filename named no projection. A manual 'vr' override makes it VR;
    # so does the resolution/aspect fallback, but only when the user hasn't
    # set an override either way. Both guess the projection the same way.
    if override == 'vr' or (override is None and dims and _dims_suggest_vr(*dims)):
        return _vr_projection(_stem(name), 'mkx200', 'sbs')

    return screen, stereo, is_3d


def detect_vr_format(filename):
    """Detect VR projection and stereo mode from filename.

    Returns (screenType, stereoMode, is3d). Mirrors renderer/js/vr-detect.js —
    optimized for recall so the HereSphere/DeoVR VR group matches the library
    VR filter.

    Priority:
      1. Explicit projection/stereo tags (return accurate defaults)
      2. Known studio prefix — tokenised, separator-agnostic
      3. Broad XXVR-### / VRXX-### fallback
      4. VR resolution tags (VR180, 8KVR, ...)
      5. Bare "VR" token
    """
    name = filename or ''
    if not name:
        return 'flat', 'off', False

    # Strip trailing file extension so regex anchors work on the stem.
    stem = _stem(name)

    # 1. Explicit projection / stereo tags — most accurate defaults.
    for pattern, screen_type, stereo_mode in VR_PATTERNS:
        if re.search(pattern, stem, re.IGNORECASE):
            return screen_type, stereo_mode, stereo_mode != 'off'

    # Steps 2-5 only decide THAT the file is VR. A bare `180` beside them
    # names the projection, as it did when it matched in step 1.
    def _vr(screen_type, stereo_mode):
        return _vr_projection(stem, screen_type, stereo_mode)

    # 2. Known studio prefix — tokenise to catch both `SIVR-178` and `SIVR178`.
    for tok in _SEP_SPLIT_RE.split(stem):
        if not tok:
            continue
        upper = tok.upper()
        if upper in VR_STUDIO_FORMATS:
            return _vr(*VR_STUDIO_FORMATS[upper])
        m = _STUDIO_COMBO_RE.match(upper)
        if m and m.group(1) in VR_STUDIO_FORMATS:
            return _vr(*VR_STUDIO_FORMATS[m.group(1)])

    # 3. Broad XXVR-### / VRXX-### studio fallback.
    if _VR_STUDIO_RE.search(stem):
        return _vr('mkx200', 'sbs')

    # 4. VR resolution / projection tags (VR180, 8KVR, ...).
    if _VR_TAG_RE.search(stem):
        return _vr('mkx200', 'sbs')

    # 5. Bare "VR" as its own token — weakest signal.
    if _BARE_VR_RE.search(stem):
        return _vr('mkx200', 'sbs')

    return 'flat', 'off', False


def _get_base_url(request: Request):
    """Build base URL from request for constructing media URLs."""
    host = request.headers.get('host', f'{get_local_ip()}:5123')
    scheme = 'https' if request.url.scheme == 'https' else 'http'
    return f'{scheme}://{host}'


def _get_duration(video):
    """Get video duration in seconds (from metadata or estimate)."""
    d = video.get('duration')
    if d and isinstance(d, (int, float)) and d > 0:
        return int(d)
    return 0


def _probe_video_info(path):
    """Run ffprobe to get resolution and codec. Blocking — call from background thread."""
    try:
        from services.ffmpeg import _find_binary, run_silent
        ffprobe = _find_binary('ffprobe')
        result = run_silent(
            [ffprobe, '-v', 'quiet', '-print_format', 'json',
             '-show_streams', '-select_streams', 'v:0', path],
            capture_output=True, text=True,
            # Windows reader-thread crashes with UnicodeDecodeError when it
            # falls back to cp1252 — pin to utf-8 with replacement so
            # unmappable codec/path bytes don't kill the probe.
            encoding='utf-8', errors='replace',
            timeout=10,
        )
        if result.returncode == 0:
            data = json.loads(result.stdout)
            streams = data.get('streams', [])
            if streams:
                w = int(streams[0].get('width', 1920))
                h = int(streams[0].get('height', 1080))
                codec = streams[0].get('codec_name', 'h264')
                if codec in ('hevc', 'h265'):
                    codec = 'h265'
                elif codec in ('h264', 'avc', 'avc1'):
                    codec = 'h264'
                return w, h, codec
    except Exception:
        pass
    return None


# Cache video info per video_id — populated lazily in background
_video_info_cache = {}
_probe_pending = set()  # video_ids currently being probed


def _get_cached_video_info(video_id, video, exists=None):
    """Return cached info immediately, or defaults while probing in background.

    ``exists``: whether the caller has already found a regular file at the
    video's path. The scene routes stat it once in the threadpool and pass
    the answer, so nothing here stats on the event loop (E2-03); left None,
    it is checked here as before.
    """
    if video_id in _video_info_cache:
        return _video_info_cache[video_id]

    # Not cached — return defaults now, probe in background
    path = video.get('path', '')
    if exists is None:
        exists = bool(path) and os.path.isfile(path)
    if path and exists and video_id not in _probe_pending:
        _probe_pending.add(video_id)
        import threading
        def _bg_probe():
            result = _probe_video_info(path)
            if result:
                _video_info_cache[video_id] = result
            else:
                _video_info_cache[video_id] = (1920, 1080, 'h264')
            _probe_pending.discard(video_id)
        threading.Thread(target=_bg_probe, daemon=True).start()

    return _video_info_cache.get(video_id, (1920, 1080, 'h264'))


def _dims_for_detection(video_id, video):
    """Best-effort `(width, height)` for VR auto-detect WITHOUT probing.

    Prefers dimensions the scan already attached to the video dict, then a
    previously-probed cache entry. Returns None when neither is available —
    deliberately: the library-listing loops call this per video and must
    not kick off an ffprobe storm on large libraries. A file migrates into
    the VR group once its dimensions are known (e.g. after it's opened once
    in HereSphere, which primes the cache).
    """
    w = (video or {}).get('width')
    h = (video or {}).get('height')
    if w and h:
        return int(w), int(h)
    cached = _video_info_cache.get(video_id)
    if cached:
        return cached[0], cached[1]
    return None


# === DeoVR API ===

@router.api_route("/deovr", methods=["GET", "POST"])
async def deovr_library(request: Request):
    """DeoVR library listing — groups of scenes.

    DeoVR sends both GET and POST to this endpoint.
    Query params:
      ?filter=vr    — only VR videos
      ?filter=flat  — only flat (non-VR) videos
      ?filter=scripted — only videos with funscripts
    """
    registry = get_video_registry()
    base_url = _get_base_url(request)
    vr_filter = request.query_params.get('filter', '')

    # Group videos: VR and Scripted groups first, then by directory
    groups = {}
    vr_group = []
    scripted_group = []

    for vid_id, video in registry.items():
        name = video.get('name', '')
        # VR = any projection but flat, mono included: the same test the
        # desktop's VR filter and tests/fixtures/vr-filename-parity.json use.
        # `is3d` (stereo) left mono 180 / 360 out of the VR group (V61).
        screen, _, _ = detect_vr_format_for_video(video, dims=_dims_for_detection(vid_id, video))
        is_vr = screen != 'flat'
        has_script = bool(video.get('funscriptPath'))

        # Apply filter
        if vr_filter == 'vr' and not is_vr:
            continue
        if vr_filter == 'flat' and is_vr:
            continue
        if vr_filter == 'scripted' and not has_script:
            continue

        item = {
            'title': os.path.splitext(name)[0],
            'videoLength': _get_duration(video),
            'thumbnailUrl': f'{base_url}/api/media/thumb/{vid_id}',
            'video_url': f'{base_url}/deovr/{vid_id}',
        }

        # Add to VR group
        if is_vr:
            vr_group.append(item)

        # Add to scripted group
        if has_script:
            scripted_group.append(item)

        # Add to source group (uses source name from settings, falls back to parent folder)
        group_name = video.get('sourceName') or os.path.basename(os.path.dirname(video.get('path', ''))) or 'Library'
        if group_name not in groups:
            groups[group_name] = []
        groups[group_name].append(item)

    scenes = []

    # VR group first (if any VR videos exist)
    if vr_group and vr_filter != 'flat':
        scenes.append({
            'name': 'VR Videos',
            'list': sorted(vr_group, key=lambda x: x['title'].lower()),
        })

    # Scripted group (if any)
    if scripted_group and vr_filter != 'vr':
        scenes.append({
            'name': 'With Funscript',
            'list': sorted(scripted_group, key=lambda x: x['title'].lower()),
        })

    # Directory groups
    for group_name, items in sorted(groups.items()):
        scenes.append({
            'name': group_name,
            'list': sorted(items, key=lambda x: x['title'].lower()),
        })

    # DeoVR requires Content-Length (chunked encoding breaks its JSON parser)
    body = json.dumps({'scenes': scenes, 'authorized': '0'}, ensure_ascii=False)
    return Response(
        content=body,
        media_type='application/json',
        headers={
            'Access-Control-Allow-Origin': '*',
            'Content-Length': str(len(body.encode('utf-8'))),
        },
    )


@router.api_route("/deovr/{video_id}", methods=["GET", "POST"])
async def deovr_scene(video_id: str, request: Request):
    """DeoVR scene detail — full metadata for one video."""
    registry = get_video_registry()
    video = registry.get(video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Scene not found")

    # Record VR activity for auto-connect companion bridge
    client_ip = request.client.host if request.client else None
    if client_ip and client_ip not in ('127.0.0.1', '::1', 'localhost'):
        record_vr_activity(client_ip, video_id)

    base_url = _get_base_url(request)
    name = video.get('name', '')
    title = os.path.splitext(name)[0]
    duration = _get_duration(video)
    path = video.get('path', '')

    # ONE stat, in the threadpool (E2-03): is there a file, and its size. It
    # used to be an isfile and a getsize on the event loop, and on a
    # spun-down or offline drive a stat can take seconds, during which
    # /health went unanswered (a busy backend read as a dead one).
    size = await asyncio.to_thread(_regular_file_size, path) if path else None
    exists = size is not None

    # Prime the resolution cache for THIS scene (off the event loop) so VR
    # auto-detect sees real dimensions on first open. Only this one video
    # is probed per request — no library-wide probe storm.
    if video_id not in _video_info_cache and exists:
        info = await asyncio.to_thread(_probe_video_info, path)
        if info:
            _video_info_cache[video_id] = info
    width, height, codec = _get_cached_video_info(video_id, video, exists=exists)

    screen_type, stereo_mode, is_3d = detect_vr_format_for_video(video, dims=(width, height))

    # Build encodings
    file_size = size or 0

    size_label = f'{file_size / (1024**3):.1f} GB' if file_size > 1024**3 else f'{file_size / (1024**2):.0f} MB'

    encodings = [{
        'name': codec,
        'videoSources': [{
            'resolution': height,
            'height': height,
            'width': width,
            'size': file_size,
            'url': f'{base_url}/api/media/stream/{video_id}',
        }],
    }]

    # Build funscript array
    fleshlight = []
    fs_path = video.get('funscriptPath')
    if fs_path:
        fs_name = os.path.basename(fs_path)
        fleshlight.append({
            'title': fs_name,
            'url': f'{base_url}/api/media/script/{video_id}',
        })

    # Auto-generate chapter timestamps every 5 minutes for navigation
    timestamps = []
    if duration > 300:  # only for videos > 5 min
        interval = 300  # 5 minutes
        t = interval
        while t < duration:
            mins = int(t // 60)
            timestamps.append({'ts': int(t), 'name': f'{mins} min'})
            t += interval

    scene = {
        'id': video_id,
        'title': title,
        'authorized': 1,
        'description': '',
        'date': int(time.time()),
        'is3d': is_3d,
        'screenType': screen_type,
        'stereoMode': stereo_mode,
        'videoLength': duration,
        'thumbnailUrl': f'{base_url}/api/media/thumb/{video_id}',
        'encodings': encodings,
        'fleshlight': fleshlight,
        'timeStamps': timestamps,
        'isScripted': bool(fs_path),
        'isFavorite': False,
        'fullVideoReady': True,
        'fullAccess': True,
    }

    body = json.dumps(scene, ensure_ascii=False)
    return Response(
        content=body,
        media_type='application/json',
        headers={
            'Access-Control-Allow-Origin': '*',
            'Content-Length': str(len(body.encode('utf-8'))),
        },
    )


# === HereSphere API ===

# --- HereSphere library metadata ------------------------------------------
#
# `dateAdded` comes from the file's mtime, which is a stat() per video. On a
# NAS-backed library that is thousands of network round trips, and /scan walks
# the WHOLE library — so the results are memoised for the process lifetime and
# the whole build runs off the event loop. A backend that stops answering
# /health during a scan is reported as a dead backend (see Python Backend.md).
_mtime_cache: dict[str, str] = {}


def _date_added(path):
    """File mtime as YYYY-MM-DD, or None when it cannot be read.

    Deliberately NOT reused as `dateReleased`. We have no idea when a studio
    released anything, and inventing one from mtime would give HereSphere a
    "sort by release date" that looks like it works and silently is not.
    Omitting the field leaves that sort empty, which is honest.
    """
    if not path:
        return None
    cached = _mtime_cache.get(path)
    if cached is not None:
        return cached
    try:
        stamp = time.strftime('%Y-%m-%d', time.localtime(os.path.getmtime(path)))
    except OSError:
        return None
    _mtime_cache[path] = stamp
    return stamp


def _category_index():
    """`videoPath -> [category name]`, resolved from ids once per request."""
    names = {c.get('id'): c.get('name') for c in get_categories() if c.get('id')}
    out = {}
    for video_path, ids in get_video_categories().items():
        resolved = [names[i] for i in (ids or []) if names.get(i)]
        if resolved:
            out[video_path] = resolved
    return out


def _playlist_index():
    """`videoPath -> [playlist name]`."""
    out = {}
    for pl in get_playlists():
        name = pl.get('name')
        if not name:
            continue
        for video_path in pl.get('videoPaths') or []:
            out.setdefault(video_path, []).append(name)
    return out


def _library_tags(video, categories=None, playlists=None):
    """Untimed `Category:Tag` tags describing a video.

    HereSphere's tag browser and filters key off these, and the spec's format
    is `Category:Tag` — the part before the colon groups them in the UI. Shared
    by `/heresphere/{id}` and `/heresphere/scan` so the two cannot report
    different tags for the same video. Chapter tags are NOT here: they are
    per-scene navigation, and at ~12 per video they would dominate a
    library-wide scan payload for no filtering value.
    """
    path = video.get('path', '')
    tags = []
    source_name = video.get('sourceName') or os.path.basename(os.path.dirname(path))
    # The library source (or folder) the video is in, as its own group: it
    # was sent as `Studio:`, so a video with a real studio among its tags
    # had two and HereSphere's Studio filter mixed folder names with studios
    # (test run 2026-12-18 T8, Dave's choice A).
    if source_name:
        tags.append({'name': f'Source:{source_name}'})
    if video.get('hasFunscript') or video.get('funscriptPath'):
        tags.append({'name': 'Feature:Is scripted'})
    for cat in (categories or {}).get(path, []):
        tags.append({'name': f'Category:{cat}'})
    for pl in (playlists or {}).get(path, []):
        tags.append({'name': f'Playlist:{pl}'})
    # The video's own tags (Xai, 2026-12-04: "HereSphere: tags"; 2026-12-10):
    # the desktop's merged slice (yours, EroScripts, folder names, Stash; the
    # ones you hid already gone), as the phone's Tags filter has them.
    # HereSphere groups by the part before the colon: performers as Talent,
    # studios as Studio, creators as Creator, everything else as Tag.
    seen = {t['name'] for t in tags}
    for tag in (get_video_tags() or {}).get(path, []) or []:
        if not isinstance(tag, dict):
            continue
        label = str(tag.get('label') or '').strip()
        if not label:
            continue
        group = _HERESPHERE_TAG_GROUP.get(tag.get('facet'), 'Tag')
        name = f'{group}:{label}'
        if name in seen:
            continue
        seen.add(name)
        tags.append({'name': name})
    return tags


# The desktop's tag facets (routes/media.py TAG_FACETS) as HereSphere's tag groups.
_HERESPHERE_TAG_GROUP = {'performer': 'Talent', 'studio': 'Studio', 'creator': 'Creator'}


def _library_fields(video, categories=None, playlists=None):
    """The fields `/heresphere/scan` and `/heresphere/{id}` BOTH report.

    One builder, so the two cannot disagree about a video. They did: the
    scene hard-coded `dateAdded: ''`, `dateReleased: ''`, `rating: 0` and
    `isFavorite: False` while /scan sent the real dateAdded and omitted the
    rest, so a video's added date and rating changed depending on whether
    HereSphere had opened it (V64). Fields FunSync cannot answer (rating,
    favorites, comments, isFavorite, dateReleased) are absent here on
    purpose; see the /scan docstring.

    Blocking: `dateAdded` is a stat() per video. Call it off the event loop.
    """
    fields = {
        'title': os.path.splitext(video.get('name', '') or '')[0],
        # Milliseconds, per the spec. `_get_duration` is seconds and reads
        # the registry's cached value (no ffprobe here).
        'duration': float(_get_duration(video)) * 1000.0,
        'tags': _library_tags(video, categories, playlists),
    }
    date_added = _date_added(video.get('path', ''))
    if date_added:
        fields['dateAdded'] = date_added
    return fields


def _sort_key(video):
    """Title to sort a HereSphere library entry by.

    Matches what `/heresphere/{id}` reports as the scene `title` — the
    filename without its extension — so the order the user sees in the list
    agrees with the names they see on the scenes.
    """
    name = video.get('name', '') or ''
    return os.path.splitext(name)[0].lower()


def _sorted_urls(entries):
    """Order `(sort_key, url)` pairs by title and return just the URLs.

    HereSphere's library format is a bare list of URLs per section, unlike
    DeoVR's, whose entries are objects carrying a `title` — so DeoVR's
    `sorted(..., key=title)` had an obvious key to use and this did not.
    Applying `sorted()` to the URLs instead looked equivalent and was not:
    every URL ends in `_path_to_id(path)`, an **md5 hex digest**, so the
    library came back in hash order — stable, arbitrary, and impossible to
    read as anything but "sorting is broken" (pallokala2, thread #338).
    Measured before the fix: the first eight titles served came out S, T, S,
    C, H, B, X, A.

    The URL is therefore never the sort key. Carry the title alongside it.
    """
    return [url for _, url in sorted(entries, key=lambda e: (e[0], e[1]))]


@router.api_route("/heresphere", methods=["GET", "POST"])
async def heresphere_library(request: Request):
    """HereSphere library listing.

    Query params:
      ?filter=vr    — only VR videos
      ?filter=flat  — only flat (non-VR) videos
      ?filter=scripted — only videos with funscripts
    """
    registry = get_video_registry()
    base_url = _get_base_url(request)
    vr_filter = request.query_params.get('filter', '')

    groups = {}
    vr_entries = []
    scripted_entries = []

    for vid_id, video in registry.items():
        name = video.get('name', '')
        # VR = any projection but flat, mono included (see deovr_library).
        screen, _, _ = detect_vr_format_for_video(video, dims=_dims_for_detection(vid_id, video))
        is_vr = screen != 'flat'
        has_script = bool(video.get('funscriptPath'))

        if vr_filter == 'vr' and not is_vr:
            continue
        if vr_filter == 'flat' and is_vr:
            continue
        if vr_filter == 'scripted' and not has_script:
            continue

        url = f'{base_url}/heresphere/{vid_id}'
        # Sort key carried alongside the URL. The URL cannot supply one: it
        # ends in `_path_to_id`, an md5 hex digest, so sorting URLs sorts
        # HASHES. See the comment on `_sorted_urls`.
        entry = (_sort_key(video), url)

        if is_vr:
            vr_entries.append(entry)
        if has_script:
            scripted_entries.append(entry)

        path = video.get('path', '')
        group_name = video.get('sourceName') or os.path.basename(os.path.dirname(path)) or 'Library'
        if group_name not in groups:
            groups[group_name] = []
        groups[group_name].append(entry)

    library = []

    if vr_entries and vr_filter != 'flat':
        library.append({'name': '🥽 VR Videos', 'list': _sorted_urls(vr_entries)})

    if scripted_entries and vr_filter != 'vr':
        library.append({'name': '🎮 With Funscript', 'list': _sorted_urls(scripted_entries)})

    for group_name, entries in sorted(groups.items(), key=lambda kv: kv[0].lower()):
        library.append({'name': group_name, 'list': _sorted_urls(entries)})

    return JSONResponse(
        content={'access': 1, 'library': library},
        headers={
            'Access-Control-Allow-Origin': '*',
            'HereSphere-JSON-Version': '1',
        },
    )


@router.api_route("/heresphere/scan", methods=["GET", "POST"])
async def heresphere_scan(request: Request):
    """HereSphere library scan — the whole library's metadata in one request.

    Without this, HereSphere has to GET every scene URL individually to fill
    its UI ("The app will scan the entire list and send a http GET request to
    every video url"), and until it has done so it has nothing to sort, filter
    or search on. That is the half of pallokala2's report (#338) that the
    listing-order fix does not touch.

    Declared BEFORE `/heresphere/{video_id}` — FastAPI matches routes in
    definition order, and the parameterised route would otherwise swallow
    `/scan` and answer 404 "Scene not found".

    Fields are supplied only where FunSync actually knows the answer. We have
    no ratings, no favourites and no comment counts, and no notion of a studio
    release date, so `rating`, `favorites`, `comments`, `isFavorite` and
    `dateReleased` are omitted rather than filled with zeros — a zero rating
    sorts as a real rating, and a made-up release date produces an order that
    looks right and is not.
    """
    registry = get_video_registry()
    base_url = _get_base_url(request)

    def _build():
        # Whole body built off the event loop. It walks every video and stats
        # each file for its mtime; run inline on the handler it would block
        # /health, and a backend that goes quiet reads as a dead backend.
        categories = _category_index()
        playlists = _playlist_index()
        entries = []
        for vid_id, video in registry.items():
            # title, duration (ms), tags, dateAdded: shared with the scene.
            # The duration probe is a background pass kicked off by
            # register_videos, so a video the probe has not reached yet
            # reports 0 and is simply unsorted until the next scan.
            item = {
                'link': f'{base_url}/heresphere/{vid_id}',
                **_library_fields(video, categories, playlists),
            }
            entries.append(item)
        entries.sort(key=lambda e: (e['title'].lower(), e['link']))
        return entries

    scan_data = await asyncio.to_thread(_build)

    return JSONResponse(
        content={'scanData': scan_data},
        headers={
            'Access-Control-Allow-Origin': '*',
            'HereSphere-JSON-Version': '1',
        },
    )


@router.api_route("/heresphere/{video_id}", methods=["GET", "POST"])
async def heresphere_scene(video_id: str, request: Request):
    """HereSphere scene detail."""
    registry = get_video_registry()
    video = registry.get(video_id)
    if not video:
        raise HTTPException(status_code=404, detail="Scene not found")

    # Record VR activity for auto-connect companion bridge
    client_ip = request.client.host if request.client else None
    if client_ip and client_ip not in ('127.0.0.1', '::1', 'localhost'):
        record_vr_activity(client_ip, video_id)

    base_url = _get_base_url(request)
    duration = _get_duration(video)
    path = video.get('path', '')

    # ONE stat, in the threadpool (E2-03), as in deovr_scene.
    size = await asyncio.to_thread(_regular_file_size, path) if path else None
    exists = size is not None

    # Prime the resolution cache for THIS scene (off the event loop) so VR
    # auto-detect + the media block below see real dimensions on first
    # open. Only this one video is probed per request — no library-wide
    # probe storm.
    if video_id not in _video_info_cache and exists:
        info = await asyncio.to_thread(_probe_video_info, path)
        if info:
            _video_info_cache[video_id] = info
    width, height, codec = _get_cached_video_info(video_id, video, exists=exists)

    screen_type, stereo_mode, is_3d = detect_vr_format_for_video(video, dims=(width, height))

    # Map DeoVR screenType to HereSphere projection
    projection_map = {
        'dome': 'equirectangular',
        'sphere': 'equirectangular360',
        'mkx200': 'fisheye',
        'mkx220': 'fisheye',
        'rf52': 'fisheye',
        'fisheye': 'fisheye',
        'flat': 'perspective',
    }
    projection = projection_map.get(screen_type, 'perspective')

    # Lens for fisheye types
    lens_map = {'mkx200': 'MKX200', 'mkx220': 'MKX220', 'rf52': 'RF52', 'fisheye': 'Linear'}
    lens = lens_map.get(screen_type, 'Linear')

    # FOV
    fov = 180.0 if screen_type in ('dome', 'mkx200', 'mkx220', 'rf52', 'fisheye') else 360.0 if screen_type == 'sphere' else 0.0

    # File info (the stat above)
    file_size = size or 0

    size_label = f'{file_size / (1024**3):.1f} GB' if file_size > 1024**3 else f'{file_size / (1024**2):.0f} MB'

    # Media sources
    media = [{
        'name': f'{height}p - {size_label}',
        'sources': [{
            'resolution': str(height),
            'height': height,
            'width': width,
            'size': file_size,
            'url': f'{base_url}/api/media/stream/{video_id}',
        }],
    }]

    # Scripts
    scripts = []
    fs_path = video.get('funscriptPath')
    if fs_path:
        fs_name = os.path.basename(fs_path)
        scripts.append({
            'name': fs_name,
            'url': f'{base_url}/api/media/script/{video_id}',
        })

    # Title, duration, dateAdded and the untimed tags come from the builder
    # /heresphere/scan uses, so the two can never disagree about a video
    # (V64). Off the event loop: dateAdded stats the file.
    common = await asyncio.to_thread(
        lambda: _library_fields(video, _category_index(), _playlist_index()))
    tags = common['tags']

    # Auto-generate chapter tags for navigation (every 5 min). Scene-only:
    # they are timeline markers, not something to filter a library by.
    if duration > 300:
        interval = 300
        t = interval
        while t < duration:
            mins = int(t // 60)
            tags.append({
                'name': f'{mins} min',
                'start': int(t * 1000),
                'end': int(min(t + interval, duration) * 1000),
                'track': 0,
            })
            t += interval

    # Subtitles
    subtitles = []
    sub_path = video.get('subtitlePath')
    if sub_path:
        sub_name = os.path.basename(sub_path)
        sub_ext = os.path.splitext(sub_name)[1].lower()
        subtitles.append({
            'name': sub_name,
            'language': 'English',
            'url': f'{base_url}/api/media/subtitle/{video_id}',
        })

    stereo_hs = 'sbs' if stereo_mode == 'sbs' else 'tb' if stereo_mode == 'tb' else 'mono'

    # No rating, isFavorite or dateReleased: FunSync has none, and a zero
    # rating or an empty date sorts as a real value (see /heresphere/scan).
    scene = {
        'access': 1,
        'title': common['title'],
        'description': '',
        'thumbnailImage': f'{base_url}/api/media/thumb/{video_id}',
        'duration': common['duration'],  # milliseconds
        'projection': projection,
        'stereo': stereo_hs,
        'fov': fov,
        'lens': lens,
        'scripts': scripts,
        'subtitles': subtitles,
        'tags': tags,
        'media': media,
        'writeFavorite': False,
        'writeRating': False,
        'writeTags': False,
        'writeHSP': False,
    }
    if 'dateAdded' in common:
        scene['dateAdded'] = common['dateAdded']

    return JSONResponse(
        content=scene,
        headers={
            'Access-Control-Allow-Origin': '*',
            'HereSphere-JSON-Version': '1',
        },
    )
