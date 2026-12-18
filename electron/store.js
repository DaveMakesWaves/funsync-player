// Store — main process data store wrapping electron-conf
const { randomUUID } = require('crypto');

let Conf = null;
let conf = null;

const DEFAULTS = {
  settings: {
    handy: {
      connectionKey: '',
      defaultOffset: 0,
      slideMin: 0,
      slideMax: 100,
      scriptHostMode: 'local',
      syncRounds: 30,
      // Handy invert (#276/#390): flip the stroke (pos -> 100 - pos). Off by
      // default. Readers test `=== true`, so a missing key is off as well.
      inverted: false,
    },
    player: {
      volume: 80,
      theme: 'dark',
      // Interface style — 'classic' (current look) or 'modern' (same palette,
      // modernised depth/spacing/motion). Orthogonal to `theme`. See
      // notes/features/SCOPE-modern-theme.md. 'holiday' (v0.10.1) is Modern
      // with a festive palette, the logo in a Santa hat and falling snow
      // (renderer/js/holiday.js).
      uiStyle: 'classic',
      // Holiday's falling snow, Settings > Appearance (shown under Holiday).
      // On by default; it only ever shows with the Holiday style chosen.
      holidaySnow: true,
      // Buttplug Hybrid output (vibrate / rotate / e-stim): fade its position
      // part to off during a script hold (EroScripts #434, 2026-11-23).
      // Devices ▸ Buttplug ▸ Output tuning. Off: Hybrid keeps a base level.
      hybridHoldFade: false,
      // Device simulator, set on the widget itself (v0.10.1, powerkool; Dave:
      // "draggable like ofs"): direction and colour from its right-click menu
      // ('device' follows the Handy's Invert), size { w, h } (CSS px) from its
      // corner grip and position { x, y } (fractions of the window) from a
      // drag; null = the default size / spot.
      deviceSimDirection: 'device',
      deviceSimColor: 'accent',
      deviceSimSize: null,
      deviceSimPosition: null,
      // The turn (degrees clockwise, 0 = upright) from the knob on its top
      // end or the menu's Turn 90° (Dave 2026-11-22, like OFS).
      deviceSimRotation: 0,
      // Custom colour… in the simulator's right-click menu (deviceSimColor
      // 'custom'); the swatches are fixed (Dave 2026-11-22: more colours).
      deviceSimCustomColor: '#e94560',
      // The other axes beside the simulator's bar (editor work list 2.5,
      // 2026-11-24), from its right-click menu: the look ('3d', the shaded
      // receiver, Dave's default; or a 2D one for a PC that struggles with
      // 3D: 'drawing', 'bars', 'gauges'), the 3D picture's width in px
      // (dragged with its corner grip, 100-420; the old 'small' / 'large'
      // still read as 150 / 230) and view ('quarter' | 'front' | 'side' |
      // 'above', or { yaw, tilt } in degrees after a turn with the wheel).
      // New keys, no migration.
      deviceSimLook: '3d',
      deviceSim3dSize: 150,
      deviceSim3dView: 'quarter',
      // Align to the video (work list 5.4): { tip: {x, y}, base: {x, y} },
      // fractions of the video picture; null = not aligned (Reset clears it).
      deviceSimAlign: null,
      // Interface size, Settings > Appearance (Pudknocker #372, V79): the
      // main window's zoom in percent, one of electron/ui-scale.js
      // UI_SCALE_STEPS. Applied by main when the window is created, and
      // saved by the View menu's Ctrl+= / Ctrl+- / Ctrl+0 too.
      uiScale: 100,
      recentFiles: [],
      gapSkip: {
        mode: 'off',
        threshold: 10000,
      },
      upNext: {
        mode: 'auto',
        countdownSec: 10,
      },
      // Auto-play when Up Next / auto-advance moves to the next video.
      // Was declared ONLY in settings-panel's SETTINGS_DEFAULTS and never
      // here, so `get()` returned undefined for anyone who had not toggled
      // it. That happened to behave correctly — undefined is falsy and the
      // intended default is false — which is exactly how this class of drift
      // hides. Declared explicitly so the two files agree and the behaviour
      // is by design rather than by luck.
      autoplayOnAdvance: false,
      // Start playing as soon as a video is opened from the library
      // (jwonone #322). Off by default: loading paused is the safer
      // default when a single click can set a device moving, and it is
      // the behaviour everyone already has. Distinct from
      // `autoplayOnAdvance`, which covers Up Next / auto-advance only.
      // MUST match SETTINGS_DEFAULTS in settings-panel.js.
      autoplayOnOpen: false,
      // Resume a video opened from the library (Xai, Discord 2026-12-04):
      // 'off' (playlists only remember a position, as before), 'ask' (the
      // library remembers too and asks), 'always' (resumes, with a toast).
      // MUST match SETTINGS_DEFAULTS in settings-panel.js.
      resumeFromLibrary: 'off',
      // A script with no video (Filters > Scripts, a playlist's script
      // entry) plays in the full player over a silent track, as a video
      // does (powerkool, forum #523). Off: the script player, as before.
      // MUST match SETTINGS_DEFAULTS in settings-panel.js.
      scriptsInPlayer: false,
      // 'multi' since 0.9.3 — see the matching entry in settings-panel.js's
      // SETTINGS_DEFAULTS, which MUST agree with this one.
      //
      // These two drifted, and this is the copy that decides anything. The
      // panel constant is only a falsy-fallback and the value the ↻ reset
      // button writes; every actual read — `_autoPromoteEligibleVideos`,
      // `_countAutoPromotionEligible`, the select's initial value — goes
      // through DataService, whose cache is seeded from this object. So
      // flipping the panel constant alone changed nothing for anyone:
      // `get()` returned 'single' from here, truthily, and the fallback
      // never ran. stingray upgraded, still got single-axis, and only got
      // multi-axis by quitting and adding the key to config.json by hand —
      // which is exactly what this default now does for him.
      //
      // The key is absent from real config.json files (verified), so
      // electron-conf's default merge means changing it here reaches every
      // user who has never touched the setting. Pinned by a test that
      // compares the two constants, because the drift is the bug.
      preferMultiAxis: 'multi',
      // Dragging a range slider in the Connection panel jogs the device to
      // that boundary while nothing is playing, so you can see where it
      // physically sits — stingray uses it to re-find the position after
      // changing sleeve (2026-08-24). On by default: it only moves a device
      // whose slider you are holding, and every send path refuses while
      // playback owns the device. Switchable anyway, because a device that
      // moves unprompted must always be something the user can stop.
      // MUST match SETTINGS_DEFAULTS in settings-panel.js.
      rangeLivePreview: true,
      smoothing: 'linear',
      speedLimit: 0,
      // Orgasm Switch (hold-X) behaviour:
      //   'hold'   — hold to ride the looping script, release returns to main
      //   'toggle' — press to start the finisher looping, press again to stop
      //              the device(s) (no return to the main script)
      orgasmSwitchMode: 'hold',
      // X into the next video (Dave 2026-11-26, as Z's edgeHoldAcrossVideos):
      // false = a video change ends the finisher; true = it plays on, the new
      // video's script waits and a note says how to end it.
      orgasmAcrossVideos: false,
      // Orgasm Switch source (Downlow87 #373). `enabled: false` = the script
      // file(s) set with Configure…, as always. On, the finisher is a pattern
      // generated by script-modifiers.js generatePattern (`type` is one of its
      // types) and the file configuration is kept untouched for switching
      // back. Read through renderer/js/orgasm-pattern.js (`=== true`).
      orgasmPattern: {
        enabled: false,
        type: 'sine',
        bpm: 120,
        min: 0,
        max: 100,
      },
      // Orgasm Switch source "Pattern from the library" (next major).
      // `enabled: false` = off (today). `speed: null` = the pattern's own
      // speed; `min` / `max: null` = its own place. Read through
      // renderer/js/pattern-source.js (MUST match ORGASM_LIBRARY_DEFAULTS).
      orgasmLibraryPattern: {
        enabled: false,
        // null = no pattern chosen (Dave, 2026-11-17: no default until the
        // user picks one; these keys never shipped before that).
        id: null,
        speed: null,
        reversed: false,
        min: null,
        max: null,
      },
      // Edge Hold (Z) while on: 'stop' = stop the devices (today),
      // 'pattern' = play `edgePattern` (same shape as above, no `enabled`;
      // MUST match EDGE_PATTERN_DEFAULTS in renderer/js/pattern-source.js).
      edgeHoldAction: 'stop',
      // Z into the next video (lr_x3 #447, Dave 2026-11-26): false = a new
      // video resets Z (off, its script plays); true = Z stays on, the new
      // video's script waits and a note says how to start it.
      edgeHoldAcrossVideos: false,
      edgePattern: {
        id: null,
        speed: null,
        reversed: false,
        min: null,
        max: null,
      },
      // Global hotkeys (Eroto #316): action → Electron accelerator, e.g.
      // { playPause: 'Ctrl+Alt+Shift+P' }. Actions: playPause, orgasm, edge.
      // Empty = none registered; opt-in only, set in Settings > Playback >
      // Global hotkeys (V47). Registered by electron/global-shortcuts.js.
      globalShortcuts: {},
      // VR zoom with no Ctrl (Buck Nakkidd, Discord 2026-11-27): {code, mods}
      // per action as KeyCapture gives it, null = no key. Settings > Keyboard.
      // MUST match VR_ZOOM_KEY_DEFAULTS in renderer/js/vr-zoom-keys.js.
      vrZoomKeys: { in: { code: 'Equal', mods: {} }, out: { code: 'Minus', mods: {} } },
      // Pick a random script variation each time a multi-variant video
      // loads (zaikechi #209/#221). Beats pinned defaults while on.
      randomVariantOnPlay: false,
      // Carry the playback rate across videos instead of resetting to 1x
      // on each load. Off by default — resetting matches YouTube / VLC and
      // avoids "why is this at 2x?" the next morning — but a community
      // report (2026-08-05) uses non-1x constantly and re-picked it every
      // time. Read live by VideoPlayer at each load.
      rememberPlaybackSpeed: false,
      // Inline visualization overlays during normal playback (zaikechi
      // #209): TL = windowed timeline graph, HM = full-duration heatmap
      // strip. Independent toggles via the player's TL/HM buttons.
      inlineTimeline: false,
      inlineHeatmap: false,
      // A 2px playhead marker on the HM strip (zaikechi #381), Settings >
      // Playback. Off by default: the strip looks as it always has.
      inlineHeatmapPlayhead: false,
      // Where TL / HM sit: 'overlay' (over the bottom of the video, as it
      // always was) or 'below' (the video shrinks and they sit under it).
      // zaikechi #381; Dave 2026-11-22 wanted both, overlay by default.
      inlineVizPlacement: 'overlay',
      // A row of frames along the seek bar (powerkool #433, 2026-11-23): off by default (Dave).
      seekFrameStrip: false,
      // The audio visualiser's style in the player's audio tile, picked by right-clicking the tile (Dave 2026-12-15):
      // 'strip' (the loudness strip, as it was), 'spectrum', 'wave' or 'spiral' (the hypnosis spiral).
      audioVisualiser: 'strip',
      // The Timeline overlay's window (ms: 5000 / 10000 / 20000 / 30000) and
      // where its playhead sits ('centre' or 'left', more of what is coming).
      // zaikechi #381, 2026-11-22: 5 s, centred, as it always was.
      inlineTimelineWindowMs: 5000,
      inlineTimelineAnchor: 'centre',
      // The queue panel docked beside the video (the video gets smaller) or
      // over it (false, as it always was). zaikechi #381, 2026-11-22: the
      // panel's own dock button.
      queueDocked: false,
      // Whether the device simulator (D key / the ⋮ menu's "Device
      // simulator", zaikechi #381) was on screen, so it comes back after a
      // restart like the TL / HM toggles beside it (Dave, 2026-11-04). Off
      // by default: a first launch looks as it always has.
      deviceSimulatorVisible: false,
      // Nav-bar buttons the user has hidden (zaikechi #381), Settings >
      // Appearance > Navigation bar. All false = every button shows, as
      // before. Library and Settings are not in here: they can never be
      // hidden. Readers test `=== true`, so a missing key shows the button.
      navHidden: {
        playlists: false,
        categories: false,
        eroscripts: false,
        devices: false,
        remote: false,
        vr: false,
      },
      // Keep the video playing in a docked corner overlay while browsing
      // the library, instead of stopping on leave (mini-player). Default
      // OFF since 0.9.3, as promised publicly to lr_x3: leaving the player
      // should stop the video (and the device) unless the user asked for
      // otherwise. Every reader requires an explicit `true`.
      //
      // Who this reaches: fresh installs (electron-conf seeds the file from
      // DEFAULTS), and installs whose config.json predates the key, via the
      // read-time applyDefaults merge. It does NOT reach installs first run
      // on 0.8.0-0.9.2: electron-conf wrote `"miniPlayer": true` into their
      // file at first launch, and that is indistinguishable on disk from a
      // user who switched it on. A stored value is a choice, so it is left.
      // MUST match SETTINGS_DEFAULTS in settings-panel.js.
      miniPlayer: false,
      // Linux only: VA-API hardware video decode. Default on (prior
      // behaviour). Turn off if video won't play — a broken VA-API driver
      // (esp. nvidia-vaapi) errors instead of falling back to software.
      // Read directly in main.js before app.whenReady (Chromium flags).
      hwVideoDecode: true,
      // Windows only: turn off DirectComposition (the 10 s playback freeze
      // under the timeline / simulator, 2026-11-20; electron/gpu-switches.js).
      // Default OFF (opt-in; the pause looked system-wide on Dave's laptop).
      // Read directly in main.js before app.whenReady (`=== true`).
      smoothOverlays: false,
      // i18n — locked decisions in notes/features/IMPL-multi-language.md
      // #2: default is English, not 'auto'.
      // #3: _localeOfferedFor tracks the locale that's already been
      //     surfaced via the first-launch toast so we don't re-offer.
      language: 'en',
      _localeOfferedFor: null,
      // What's new opens once after an update (Dave, 2026-12-01). Off: it
      // never opens by itself (Settings > Help still opens it). A new key, no
      // MIGRATIONS entry: applyDefaults fills it. Which version was seen is
      // NOT here: userData/whats-new.json (electron/whats-new-state.js).
      // MUST match SETTINGS_DEFAULTS in settings-panel.js.
      showWhatsNew: true,
    },
    backend: {
      port: 5123,
      localIp: 'auto',
    },
    library: {
      directory: '',
      sources: [],
      associations: {},
      manualVariants: {},
      // Per-path manual VR-classification override. Value is `'vr'` or
      // `'flat'`; absent means use the auto-detection heuristic.
      // Tri-state covers both flipping a missed VR file → VR and
      // clearing a false-positive on a flat file with a VR-like token.
      manualVRType: {},
      // Per-path VR-as-flat playback override. Legacy two-string shape
      // — value was `'left'` or `'right'`. Kept indefinitely as a read
      // fallback for downgrade safety (a user reverting to <0.7.x still
      // sees their saved eye preference). New writes go to vrFormat
      // below; this key is not updated post-migration.
      vrFlatten: {},
      // Phase 1 of VR-flatten expansion (2026-05-21). Per-path richer
      // schema:
      //   { projection: 'sbs-half'|'sbs-full'|'tb-half'|'tb-full'|'flat',
      //     eye: 'left'|'right'|null,
      //     zoom: 1.0,
      //     source: 'auto'|'manual' }
      // Old vrFlatten entries lazy-migrate on read; no batch migration.
      // Non-planar projections (fisheye/equirect/MKX/RF52/EAC) reserved
      // for Phase 2a/2b — they appear disabled in the panel dropdown.
      vrFormat: {},
      // Per-path custom thumbnail override. Two shapes:
      //   `{ seekPct: 0..1 }` — pinned frame (legacy shape, no `type` key)
      //   `{ type: 'image', imagePath }` — user-uploaded poster, imported
      //     into userData/custom-thumbs by main.js (community #217)
      // Absent means auto (10%-mark frame).
      customThumbnails: {},
      // A playlist's cover image (Dave, 2026-08-06: chosen by the user, never
      // assigned; built 2026-11-23): { [playlistId]: { imagePath } }, the image
      // imported into userData/custom-thumbs as a poster is. Absent = no cover.
      playlistCovers: {},
      // Per-path resume position — "continue where you left off"
      // (community request 2026-08-05). Shape:
      //   `{ position: seconds, duration: seconds, updatedAt: epochMs }`
      // Keyed by VIDEO PATH, not playlist, so the same video shares one
      // position everywhere it appears and library cards get progress for
      // free. Entries are written only between the thresholds in
      // renderer/js/resume-position.js and cleared on natural end.
      // `updatedAt` doubles as the last-played stamp.
      resumePositions: {},
      // How many times each video has been played (the "Most Played" sort;
      // Xai, 2026-12-04): `{ [videoPath]: { count, lastAt } }`. A play is 10 s
      // watched in one opening, from any view (app.js _samplePlayCount).
      // Forgotten with the video when you delete it (delete-plan.js).
      playCounts: {},
      // Per-playlist "where was I" marker, so reopening a playlist shows
      // which video you were last on and can offer to continue from it.
      // Shape: `{ [playlistId]: { lastVideoPath, updatedAt } }`. Separate
      // from resumePositions because that map is keyed by video path and
      // one video can sit in several playlists.
      playlistProgress: {},
      // Show the resume progress bar on cards / list rows. On by default —
      // the feature is pointless invisible — but it IS a visible watch
      // record, so it stays switchable.
      showResumeProgress: true,
      // Collapse videos sharing an identical filename to a single grid
      // entry (the same file living in two source folders). Off by default.
      // Never hides a video outright — one copy always survives; see
      // dedupeByName in renderer/js/library-search.js.
      hideDuplicateNames: false,
      // One-video folders (Pudknocker #372, FT-102): a folder holding exactly
      // one video offers every script in it as a variant of that video
      // (journeys, FapLand rounds). Off by default. Scan-time only
      // (electron/library-scan.js): nothing is stored per video, so turning
      // it off simply stops offering them.
      folderScriptsAsVariants: false,
      // Play options for Library "Shuffle All" and a category's Play all /
      // Shuffle all (zaikechi #381): the playlist options, global here
      // because the library and categories have no per-list record to hold
      // them. All false = the queues those buttons always built. Read
      // through renderer/js/library-play-options.js (`=== true`).
      playOptions: {
        loop: false,
        balanceByScript: false,
        preferUnwatched: false,
      },
      // EroScripts tags of the post each video's script came from, keyed by
      // VIDEO PATH. Recorded on download from any route (standalone panel or
      // the Associate-modal search); nothing displays it yet. Shape:
      //   `{ tags: string[], topicId, topicUrl, source, savedAt }`
      // Last write wins — the record describes the CURRENT script's post.
      scriptTags: {},
      // Tags (P1, notes/features/DESIGN-video-options.md (e)). Stored apart
      // from categories (Dave, 2026-11-17). Read through
      // renderer/js/video-tags.js effectiveTags; written only by
      // renderer/js/video-tag-edits.js, and only on an explicit action. No
      // MIGRATIONS entry: applyDefaults fills them on existing installs, and
      // every default is "no tags", i.e. the app as it was.
      //
      // Your own tags, keyed by VIDEO PATH: `{ [path]: string[] }`, as typed
      // (`facet:value` puts a tag in that facet).
      userTags: {},
      // Tags hidden on one video, keyed by VIDEO PATH: `{ [path]: key[] }`.
      // A hide outlives every refresh of the source that gives the tag.
      hiddenTags: {},
      // Disabled videos (zaikechi #381, 2026-11-23), keyed by VIDEO PATH:
      // `{ [path]: disabledAtMs }`. Never chosen by FunSync (renderer/js/disabled-videos.js).
      disabledVideos: {},
      // Read-time rules: `aliases` ({from: to}, a rename or merge),
      // `hidden` (keys hidden on every video, except where you added the tag
      // yourself) and `facetOverrides` ({tag: facet}).
      tagSettings: { aliases: {}, hidden: [], facetOverrides: {} },
      // Show tag chips on library cards. Off: cards look as they always did.
      showTagsOnCards: false,
      // Tags from folder names (forum #486; renderer/js/folder-tags.js): two
      // opt-in switches, read when the tag index is built, never stored as tags.
      folderTags: { brackets: false, folders: false },
      // Search also matches tags (forum #486; Dave 2026-12-04: an opt-in,
      // reversing "search never matches tags" only while it is on).
      searchTags: false,
      // Per-video sync offset (Pudknocker #380), keyed by VIDEO PATH:
      // `{ [path]: ms }`, a delta added on top of every device's own offset
      // while that video plays (renderer/js/video-sync-offset.js). No entry
      // = 0 = today. Moved videos re-home through app.js `_planLazyRehome`;
      // an entry is never removed because its file is missing.
      syncOffsets: {},
      // Saved streams (2026-11-23, SCOPE-saved-streams.md): a page link and
      // its script kept as a library video, path = its 'stream:<host><path>'
      // key. [] = none; no migration (absent reads as none).
      streams: [],
      collections: [],
      activeCollectionId: null,
    },
    security: {
      // Hide media file NAMES in main.log; directory and extension stay.
      // Off by default. See electron/log-redact.js for the reasoning.
      hideLogFileNames: false,
    },
    editor: {
      defaultCreator: '',
      patternPresets: [],
      // Pop-out window — size only, not position. Multi-monitor users
      // move setups around; restoring at last-saved coords on a setup
      // that no longer has that monitor lands the window off-screen.
      popoutBounds: null,
      // Fill with pattern drawer (pattern library, 2026-11-17): the last-used
      // pattern, end fit, mode, join smoothness and variation, written on
      // Apply. A convenience only: id null = the first pattern offered, and
      // speed, ramp and range always start at the pattern's own.
      patternFill: { id: null, endFit: 'stretch', mode: 'replace', join: 0.5, variation: 1 },
      // Editor speed limits (2026-11-24), units/s, 0 = not marked: the
      // timeline's lilac line above the max and dashed line below the min
      // (kinetics: the Handy stops under about 33). The max is the fastest any
      // supported toy moves, an overclocked Handy 2 Pro at full stroke (Dave:
      // "the settings limit should be the fastest any compatable toy can go";
      // renderer/js/device-speed-caps.js FASTEST_DEVICE_CAP). Never shipped as
      // 400 (it was that only within 2026-11-24), so no migration.
      maxSpeed: 640,
      minSpeed: 33,
    },
    knownDevices: [],
    buttplug: {
      port: 12345,
      // The last Sync test round trip in ms (brokenobj #431, 2026-11-23); null = never measured.
      measuredRoundTripMs: null,
    },
    tcode: {
      transport: 'serial',  // 'serial' | 'udp' | 'websocket'
      port: '',             // serial port path (legacy field, still in use)
      baudRate: 115200,
      udpHost: '',          // 2.4 GHz wireless ESP-NOW bridge etc.
      udpPort: 0,
      wsUrl: '',            // ws://device.local:81  (also restim/MFP-consumer URLs)
      precision: 3,         // 3 = TCode-0.2 (L0500), 4 = TCode-0.3 (L05000)
      updateRateHz: 60,     // keyframe poll/detect rate; higher = fast vibration survives on OSR2+/SR6 (advanced)
      axisRanges: {},
      axisEnabled: {},
    },
    autoblow: {
      token: '',
      offset: 0,
    },
    // Audience room (the pop-out). `hideKeys`: the room masks every
    // viewer's Handy key (the key rows and the add form), so a stream or a
    // screen share of it shows none. ON by default (Dave, 2026-11-19, block
    // F decision 5; off, by absence, through v0.9.2). No migration: nothing
    // stored this key before but the room's "Hide keys" button, whose first
    // press stores true, so a stored false is always a press that chose to
    // show the keys, and applyDefaults fills only a missing key. The saved
    // viewer list (`audience.viewers`) has no default here.
    audience: {
      hideKeys: true,
    },
    // E-stim audio (lr_x3, Discord 2026-12-11; renderer/js/estim-audio.js):
    // a video's e-stim audio file played on one chosen sound output. Off
    // until an output is chosen (deviceId ''); the label finds it again if
    // its id changes. level = the safety cap, 70 like the Buttplug e-stim
    // cap; fadeInMs on every start; buildUpPct 0 = the full level from the
    // start; delayMs -2500..2500 in 25 ms steps. New keys: no migration.
    estim: {
      deviceId: '',
      deviceLabel: '',
      level: 70,
      fadeInMs: 1000,
      buildUpPct: 0,
      delayMs: 0,
    },
    // Stash link (S1, notes/features/DESIGN-stash-s1.md (c)). Every default
    // is today's app: nothing Stash anywhere. `url` is the address, '' =
    // never set up; `pathRules` are `[{local, stash}]` folder prefixes. No
    // MIGRATIONS entry: applyDefaults fills them on existing installs. The
    // API key is NOT a setting: electron/stash-secret.js keeps it in its
    // own file, so it never reaches config.json, a snapshot or getAll().
    // The Stash data lives in userData/stash/library.json
    // (electron/stash-library-file.js), never in config.json.
    // `trustedCert` (Round 2, Dave's answer after Round 1): the one https
    // certificate the user chose to trust for one address,
    // `{origin, sha256, subject, at}`; null = none (today's: the system's
    // trust only). Not a secret. Written only by main (electron/stash-ipc.js).
    // `useTagRules` (the "next" lot, 2026-11-19, Dave: opt-in): "Use Stash's
    // tag aliases and sub-tags"; false = today's tags, unchanged.
    stash: {
      enabled: false,
      url: '',
      syncOnStart: false,
      pathRules: [],
      trustedCert: null,
      useTagRules: false,
    },
  },
  playlists: [],
  categories: [],
  videoCategories: {},
  _migrated: false,
};

// electron-conf is ESM-only → dynamic import. The import itself is the
// expensive half of initStore (~1s cold on the startup trace), and it
// touches nothing app-specific (no userData read — only `new Conf` does
// that), so main.js kicks it off at module load via preloadModule() and
// it resolves in parallel with Chromium init + the recovery sweep.
let _confModulePromise = null;

function preloadModule() {
  if (!_confModulePromise) _confModulePromise = import('electron-conf');
  return _confModulePromise;
}

async function initStore() {
  const mod = await preloadModule();
  Conf = mod.default || mod.Conf;
  conf = new Conf({ defaults: DEFAULTS });
  _appliedMigrations = runMigrations();
  return conf;
}

// --- One-time migrations of stored values ---
//
// The read-time default merge (applyDefaults) only fills keys that are
// absent, and electron-conf wrote the WHOLE DEFAULTS block into every config
// file it created. So a default that shipped wrong stays on every install
// first run while it shipped, exactly as if the user had picked it, and
// changing DEFAULTS never reaches them (the V54 lesson). A migration here
// rewrites such a value ONCE: its id is recorded in `_migrations` the first
// time it runs, whatever it found, so a value the user sets afterwards (the
// same one included) is never touched again. getAll() carries the record, so
// a snapshot, and a restore or recovery from one, keeps it too.
const MIGRATIONS = [
  {
    // T-Code update rate 25 Hz → 60 Hz (V77, found verifying EroScripts
    // #204). 25 was the default only in v0.8.0, so it sits in every config
    // created by a fresh 0.8.0 install (Jul 31 - Aug 6 2026). It is the rate
    // that aliased fast vibration; 0.9.0 fixed that with keyframe output and
    // made 60 the default, but those installs kept running at 25. A 25 on
    // disk cannot be told from a deliberate pick, so this moves it once; any
    // other value is the user's and is left alone.
    id: 'tcodeUpdateRate25to60',
    run() {
      if (conf.get('settings.tcode.updateRateHz') !== 25) return false;
      _write('settings.tcode.updateRateHz', 60);
      return true;
    },
  },
  {
    // Multi-axis when available, for existing installs too (Dave, 2026-11-20:
    // "make multi axis default for scripts that have multi axis available").
    // Every release v0.5.1 - v0.9.2 wrote preferMultiAxis 'single' into each
    // config it created, so the 'multi' default never reached those installs
    // and their companion axis files (.pitch, .vib ...) sat unused. A 'single'
    // on disk cannot be told from a deliberate pick, so this moves it once.
    // It changes only videos that HAVE extra axes: a one-script video plays as
    // before, a combined file already plays its axes either way, and the Handy
    // always gets the main script. Switching back to Single in Settings puts
    // the videos FunSync paired by itself back to single; anything set by hand
    // is never touched.
    id: 'preferMultiAxisSingleToMulti',
    run() {
      if (conf.get('settings.player.preferMultiAxis') !== 'single') return false;
      _write('settings.player.preferMultiAxis', 'multi');
      return true;
    },
  },
  {
    // The editor speed limit's default 400 → 640, the fastest any supported
    // toy moves (Dave, 2026-11-24: "the settings limit should be the fastest
    // any compatable toy can go"). 400 was the default only within that day's
    // uncommitted build, but electron-conf writes the whole DEFAULTS block into
    // a config it creates, so a config made by that build (a dev or test
    // install) holds it (found in the hands-on pass). Moved once; a 400 the
    // user sets afterwards is theirs.
    id: 'editorMaxSpeed400to640',
    run() {
      if (conf.get('settings.editor.maxSpeed') !== 400) return false;
      _write('settings.editor.maxSpeed', 640);
      return true;
    },
  },
  {
    // Rotate 180° off on Fisheye videos (Dave, 2026-11-27: "do the
    // migration"). Until this release every Fisheye 180 video was drawn as a
    // vertical mirror (fisheye.frag's v sign; Buck Nakkidd, Discord), which
    // looks upside down, so people turned on the per-video Rotate 180° to get
    // it the right way up (and got mirrored text). With the shader fixed,
    // that 180 now turns a correct picture upside down. Only Fisheye entries
    // with a half-turn roll are changed; Equirect, flat and every other field
    // are left as they were. Once: a Rotate 180° set afterwards is the user's.
    id: 'fisheyeRotate180Off',
    run() {
      const map = conf.get('settings.library.vrFormat');
      if (!map || typeof map !== 'object' || Array.isArray(map)) return false;
      const next = { ...map };
      let changed = false;
      for (const [videoPath, entry] of Object.entries(map)) {
        if (!entry || typeof entry !== 'object') continue;
        if (!String(entry.projection || '').startsWith('fisheye')) continue;
        const roll = Number(entry.roll);
        if (!Number.isFinite(roll) || ((roll % 360) + 360) % 360 !== 180) continue;
        next[videoPath] = { ...entry, roll: 0 };
        changed = true;
      }
      if (!changed) return false;
      _write('settings.library.vrFormat', next);
      return true;
    },
  },
];

let _appliedMigrations = [];

/**
 * Run every migration not yet recorded in `_migrations`, record each one,
 * and return the ids that changed something (main.js logs them). A
 * migration that throws is not recorded, so it is tried again next launch.
 */
function runMigrations() {
  const stored = conf.get('_migrations');
  const done = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
  const applied = [];
  for (const migration of MIGRATIONS) {
    if (done[migration.id]) continue;
    try {
      if (migration.run()) applied.push(migration.id);
    } catch (err) {
      console.warn(`[Store] migration ${migration.id} failed:`, err?.message || err);
      continue;
    }
    done[migration.id] = true;
    _write('_migrations', done);
  }
  return applied;
}

/** Ids of the migrations the last initStore() applied (changed something). */
function appliedMigrations() {
  return [..._appliedMigrations];
}

// Listeners told about every write this module makes. See subscribe().
const _writeListeners = new Set();

/**
 * The ONLY way this module writes to electron-conf. Every helper below goes
 * through it, so subscribe() hears every write.
 */
function _write(...args) {
  conf.set(...args);
  for (const listener of [..._writeListeners]) {
    try { listener(); } catch (err) { console.warn('[Store] write listener threw:', err?.message || err); }
  }
}

/**
 * Subscribe to every config write. Used by data-backup to schedule a
 * debounced snapshot after significant mutations. Returns an unsubscribe
 * function.
 *
 * Called by main.js right after initStore() so the very first write
 * (which is often the migration) is observed too.
 *
 * This used to be electron-conf's `onDidAnyChange`, which misses almost
 * every write (V05, in v0.9.2 and earlier). In electron-conf 1.3.0 the
 * `store` getter returns a SHALLOW clone, and `set('settings.player.volume',
 * 80)` mutates the nested `settings` object in place, the same object the
 * listener cached as its "old value". The deep-equal check then compares
 * an object with itself, finds no change, and never calls back. Helpers
 * that edit an array from `conf.get()` and write it back (addPlaylist,
 * assignCategory...) hit the same wall. Only writes that swap a top-level
 * key for a new value were seen, so the 60 s auto-save snapshot never fired
 * for ordinary edits. Listening to our own writes cannot miss one.
 */
function subscribe(callback) {
  if (typeof callback !== 'function') return () => {};
  _writeListeners.add(callback);
  return () => { _writeListeners.delete(callback); };
}

/**
 * Fill in anything missing from `stored` using `defaults`, recursively.
 *
 * electron-conf's `defaults` only seed a config file that does not exist yet.
 * Once `config.json` has a `settings.player` object, a NEW key added to
 * DEFAULTS under it is never merged in — `conf.get()` returns `undefined`
 * for it forever, on every existing install.
 *
 * That is not a theoretical gap. Verified against a live app on 2026-08-25:
 * `handy.syncRounds` and `player.orgasmSwitchMode` (both present in the file)
 * read back fine, while `player.rangeLivePreview`, `player.hwVideoDecode`,
 * `player.randomVariantOnPlay` and `library.showResumeProgress` — all declared
 * in DEFAULTS, none written to the file — every one returned `undefined`.
 *
 * It bites unevenly, which is why it went unnoticed. A setting read as
 * `get(x) === true` or `=== false` gets the intended default from `undefined`
 * by luck. `player.preferMultiAxis` is read as `!== 'multi'`, so `undefined`
 * fails it and multi-axis auto-promotion stayed off for every existing user
 * even after the default was corrected — the exact bug we thought we had
 * fixed twice (stingray). (This merge covers a MISSING key only. The 'single'
 * that v0.5.1 - v0.9.2 wrote into every config they created is moved once by
 * the preferMultiAxisSingleToMulti migration above, v0.10.1.)
 *
 * Merging at READ time rather than writing defaults into the file on upgrade:
 * a read-time merge is idempotent, cannot corrupt a config, and never
 * resurrects a key the user cleared on purpose.
 *
 * Rules: only `undefined` is filled — `null`, `0`, `''` and `false` are real
 * stored values and survive. Arrays are taken whole, never merged
 * element-wise, so a user's emptied list stays empty.
 */
function applyDefaults(stored, defaults) {
  if (stored === undefined) {
    return defaults === undefined ? undefined : JSON.parse(JSON.stringify(defaults));
  }
  const bothPlainObjects = stored !== null
    && typeof stored === 'object' && !Array.isArray(stored)
    && defaults !== null && defaults !== undefined
    && typeof defaults === 'object' && !Array.isArray(defaults);
  if (!bothPlainObjects) return stored;

  const out = { ...stored };
  for (const key of Object.keys(defaults)) {
    out[key] = applyDefaults(stored[key], defaults[key]);
  }
  return out;
}

function getAll() {
  const raw = JSON.parse(JSON.stringify({
    settings: conf.get('settings'),
    playlists: conf.get('playlists'),
    categories: conf.get('categories'),
    videoCategories: conf.get('videoCategories'),
    _migrated: conf.get('_migrated'),
    // The one-time migration record (runMigrations). Snapshots are built
    // from getAll() and a restore writes one back as the whole config.json,
    // so without it a restore would re-run a migration over a value the
    // user had picked since.
    _migrations: conf.get('_migrations'),
  }));
  // The renderer's DataService caches this wholesale and answers every
  // `get()` from it, so anything missing here is missing app-wide.
  raw.settings = applyDefaults(raw.settings, DEFAULTS.settings);
  return raw;
}

function getSetting(path) {
  const stored = conf.get(`settings.${path}`);
  if (stored !== undefined) return stored;
  // Same fallback for main-process reads, which never touch getAll().
  let fallback = DEFAULTS.settings;
  for (const key of String(path).split('.')) {
    if (fallback == null || typeof fallback !== 'object') return undefined;
    fallback = fallback[key];
  }
  return fallback === undefined
    ? undefined
    : JSON.parse(JSON.stringify(fallback));
}

function setSetting(path, value) {
  _write(`settings.${path}`, value);
}

/**
 * Replace the persisted sections in ONE write. Import Backup File uses it:
 * it used to write back only `settings` and drop the merged playlists,
 * categories and category assignments it had just computed (V02). Only the
 * sections passed are touched; anything else in the file is left alone.
 */
function replaceData({ settings, playlists, categories, videoCategories } = {}) {
  const patch = {};
  if (settings && typeof settings === 'object') patch.settings = settings;
  if (Array.isArray(playlists)) patch.playlists = playlists;
  if (Array.isArray(categories)) patch.categories = categories;
  if (videoCategories && typeof videoCategories === 'object') patch.videoCategories = videoCategories;
  if (Object.keys(patch).length === 0) return;
  _write(patch);
}

function addRecentFile(filePath) {
  const recent = conf.get('settings.player.recentFiles') || [];
  const filtered = recent.filter((f) => f !== filePath);
  filtered.unshift(filePath);
  _write('settings.player.recentFiles', filtered.slice(0, 20));
}

// --- Playlists ---

function getPlaylists() {
  return conf.get('playlists') || [];
}

function getPlaylist(id) {
  const playlists = getPlaylists();
  return playlists.find((p) => p.id === id) || null;
}

function addPlaylist(name) {
  const playlists = getPlaylists();
  const playlist = {
    id: randomUUID(),
    name,
    createdAt: Date.now(),
    videoPaths: [],
  };
  playlists.push(playlist);
  _write('playlists', playlists);
  return playlist;
}

function deletePlaylist(id) {
  // The Favourites playlist is the favourites (zaikechi #381): deleting it
  // would unfavourite every video at once, so it is never deleted.
  if (id === FAVOURITES_PLAYLIST_ID) return;
  const playlists = getPlaylists().filter((p) => p.id !== id);
  _write('playlists', playlists);
}

// --- Built-in and following playlists (zaikechi #381, 2026-11-23) ---

/**
 * The Favourites playlist IS the favourites: a video is a favourite while it
 * is in this playlist (renderer/js/favourites.js). A real playlist, so its
 * play options, cover, the phone, backups, a moved video's re-home and a
 * deleted video's clean-up all work as for any playlist, and an older build
 * sees an ordinary playlist. A fixed id, so it is found again after a rename.
 */
const FAVOURITES_PLAYLIST_ID = 'favourites';

/** The Favourites playlist, made the first time it is asked for (never twice). `name` names a new one only. */
/**
 * The Favourites playlist's built-in name in every language the app ships
 * (renderer/locales/*.json `library.favourites.playlistName`). Read once.
 */
let _favouritesBuiltInNames = null;
function favouritesBuiltInNames() {
  if (_favouritesBuiltInNames) return _favouritesBuiltInNames;
  const names = new Set(['Favourites']);
  for (const locale of ['en', 'de', 'es', 'fr', 'ja', 'ko', 'ru', 'zh']) {
    try {
      const n = require(`../renderer/locales/${locale}.json`)?.library?.favourites?.playlistName;
      if (typeof n === 'string' && n.trim()) names.add(n.trim());
    } catch { /* a missing bundle: its name is just not known */ }
  }
  _favouritesBuiltInNames = names;
  return names;
}

function ensureFavouritesPlaylist(name) {
  const playlists = getPlaylists();
  const found = playlists.find((p) => p.id === FAVOURITES_PLAYLIST_ID);
  const clean = typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : 'Favourites';
  if (found) {
    // It follows the language while it has a built-in name: a first launch
    // makes it before the language is chosen (test day 2026-11-24, B008:
    // German chosen, it stayed "Favourites"). A name the user gave it is kept.
    const builtIn = favouritesBuiltInNames();
    if (found.name !== clean && builtIn.has(found.name) && builtIn.has(clean)) {
      found.name = clean;
      _write('playlists', playlists);
    }
    return found;
  }
  const playlist = {
    id: FAVOURITES_PLAYLIST_ID,
    name: clean,
    createdAt: Date.now(),
    videoPaths: [],
    system: 'favourites',
  };
  playlists.unshift(playlist);
  _write('playlists', playlists);
  return playlist;
}

/**
 * A following playlist's rule (zaikechi #381: "sync a playlist with a
 * library/Category/Folder"): `{ kind: 'category', categoryId }`,
 * `{ kind: 'source', sourceId }` or `{ kind: 'folder', folderPath }`, or
 * null to stop following (the videos it holds stay). Anything else is
 * refused. Returns the stored rule (null when none), or undefined when
 * there is no such playlist.
 */
function cleanFollowRule(follow) {
  if (!follow || typeof follow !== 'object') return null;
  const str = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 4096) : null);
  if (follow.kind === 'category' && str(follow.categoryId)) return { kind: 'category', categoryId: str(follow.categoryId) };
  if (follow.kind === 'source' && str(follow.sourceId)) return { kind: 'source', sourceId: str(follow.sourceId) };
  if (follow.kind === 'folder' && str(follow.folderPath)) return { kind: 'folder', folderPath: str(follow.folderPath) };
  return null;
}

function setPlaylistFollow(id, follow) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (!playlist || playlist.id === FAVOURITES_PLAYLIST_ID) return undefined;
  const rule = cleanFollowRule(follow);
  if (rule) {
    playlist.follow = rule;
  } else {
    delete playlist.follow;
    delete playlist.excludedPaths;
  }
  _write('playlists', playlists);
  return playlist.follow || null;
}

/** The videos the user took out of a following playlist: the rule never adds them back. */
function setPlaylistExcluded(id, paths) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (!playlist || !Array.isArray(paths)) return;
  const clean = [...new Set(paths.filter((p) => typeof p === 'string' && p))];
  if (clean.length) playlist.excludedPaths = clean;
  else delete playlist.excludedPaths;
  _write('playlists', playlists);
}

function renamePlaylist(id, name) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (playlist) {
    playlist.name = name;
    _write('playlists', playlists);
  }
}

function setPlaylistLoop(id, loop) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (playlist) {
    playlist.loop = !!loop;
    _write('playlists', playlists);
  }
}

function setPlaylistShuffle(id, shuffle) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (playlist) {
    playlist.shuffle = !!shuffle;
    _write('playlists', playlists);
  }
}

// "Balance shuffle by script" (zaikechi #221): videos sharing an
// associated funscript occupy one slot in this playlist's shuffle.
function setPlaylistBalance(id, balance) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (playlist) {
    playlist.balanceByScript = !!balance;
    _write('playlists', playlists);
  }
}

// "Prefer unwatched" — shuffle draws videos you haven't finished before
// ones you have. Watched items still play, just last (see
// renderer/js/playlist-progress.js partitionByWatched).
function setPlaylistPreferUnwatched(id, prefer) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (playlist) {
    playlist.preferUnwatched = !!prefer;
    _write('playlists', playlists);
  }
}

function addVideoToPlaylist(id, videoPath) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (playlist && !playlist.videoPaths.includes(videoPath)) {
    playlist.videoPaths.push(videoPath);
    _write('playlists', playlists);
  }
}

/**
 * Replace a playlist's videoPaths with a new ordering. Used by drag/Move
 * reorder. Validates that `newVideoPaths` is the same SET as the current
 * paths (a reorder, not an add/remove) — defends against a stale renderer
 * array silently dropping or duplicating entries.
 *
 * Returns the order the playlist now has (a refusal returns it unchanged),
 * or null when there is no such playlist, so the renderer's cache follows
 * what was stored instead of what it asked for (CB-14).
 */
function setPlaylistVideoPaths(id, newVideoPaths) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (!playlist) return null;
  if (!Array.isArray(newVideoPaths)) return [...playlist.videoPaths];
  const before = [...playlist.videoPaths].sort();
  const after = [...newVideoPaths].sort();
  if (before.length !== after.length || before.some((p, i) => p !== after[i])) {
    // not a pure reorder — refuse rather than corrupt the playlist
    return [...playlist.videoPaths];
  }
  playlist.videoPaths = [...newVideoPaths];
  _write('playlists', playlists);
  return [...playlist.videoPaths];
}

function removeVideoFromPlaylist(id, videoPath) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (playlist) {
    playlist.videoPaths = playlist.videoPaths.filter((p) => p !== videoPath);
    _write('playlists', playlists);
  }
}

// Several videos in ONE write: a playlist's Select-mode Remove and its Undo
// (FT-104). Each `_write` rewrites the whole config.json synchronously, so a
// call per video blocked main for seconds on a long playlist (block E2
// review: about 7-14 ms a write, 300 of them for Select all on 300 videos).

/** The paths not already in the playlist go on its end, in the order given. */
function addVideosToPlaylist(id, videoPaths) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (!playlist || !Array.isArray(videoPaths)) return;
  const have = new Set(playlist.videoPaths);
  let added = 0;
  for (const p of videoPaths) {
    if (typeof p !== 'string' || have.has(p)) continue;
    playlist.videoPaths.push(p);
    have.add(p);
    added++;
  }
  if (added > 0) _write('playlists', playlists);
}

/** Every one of `videoPaths` out of the playlist; entries only, never a file. */
function removeVideosFromPlaylist(id, videoPaths) {
  const playlists = getPlaylists();
  const playlist = playlists.find((p) => p.id === id);
  if (!playlist || !Array.isArray(videoPaths)) return;
  const drop = new Set(videoPaths);
  const kept = playlist.videoPaths.filter((p) => !drop.has(p));
  if (kept.length === playlist.videoPaths.length) return;
  playlist.videoPaths = kept;
  _write('playlists', playlists);
}

// --- Categories ---

function getCategories() {
  return conf.get('categories') || [];
}

function addCategory(name, color, icon) {
  const categories = getCategories();
  const category = {
    id: randomUUID(),
    name,
    color,
  };
  // Only written when actually chosen. Absent means "plain colour dot",
  // which is what every pre-existing category has, so the stored shape
  // stays identical for anyone who never picks an icon.
  const clean = _cleanIcon(icon);
  if (clean) category.icon = clean;
  categories.push(category);
  _write('categories', categories);
  return category;
}

/**
 * Validate an icon before it reaches config.json.
 *
 * The renderer already normalises, but this is the last gate before user
 * config is written and a malformed value here would render as a blank
 * category on every surface until hand-edited out.
 */
function _cleanIcon(icon) {
  if (!icon || typeof icon !== 'object') return null;
  if (icon.type === 'shape') {
    return typeof icon.value === 'string' && icon.value ? { type: 'shape', value: icon.value } : null;
  }
  if (icon.type === 'emoji') {
    const v = String(icon.value || '').trim();
    // Cap the stored length. Graphemes are multi-code-unit so this is a
    // sanity bound, not a character count — the renderer does the precise
    // single-grapheme truncation.
    return v && v.length <= 16 ? { type: 'emoji', value: v } : null;
  }
  return null;
}

/**
 * Set or clear a category's icon. `null` clears it back to a colour dot.
 * Editing existing categories is the case that actually matters — an icon
 * you can only set at creation time is useless to anyone who already has
 * categories.
 */
function setCategoryIcon(id, icon) {
  const categories = getCategories();
  const category = categories.find((c) => c.id === id);
  if (!category) return;
  const clean = _cleanIcon(icon);
  if (clean) category.icon = clean;
  else delete category.icon;
  _write('categories', categories);
}

/** Set a category's colour. */
function setCategoryColor(id, color) {
  const categories = getCategories();
  const category = categories.find((c) => c.id === id);
  if (!category || typeof color !== 'string' || !color) return;
  category.color = color;
  _write('categories', categories);
}

function deleteCategory(id) {
  const categories = getCategories().filter((c) => c.id !== id);
  _write('categories', categories);
  // Clean up videoCategories references
  const mappings = conf.get('videoCategories') || {};
  for (const path of Object.keys(mappings)) {
    mappings[path] = mappings[path].filter((cid) => cid !== id);
    if (mappings[path].length === 0) delete mappings[path];
  }
  _write('videoCategories', mappings);
}

function renameCategory(id, name) {
  const categories = getCategories();
  const category = categories.find((c) => c.id === id);
  if (category) {
    category.name = name;
    _write('categories', categories);
  }
}

// --- Category Mappings ---

function assignCategory(videoPath, catId) {
  const mappings = conf.get('videoCategories') || {};
  if (!mappings[videoPath]) mappings[videoPath] = [];
  if (!mappings[videoPath].includes(catId)) {
    mappings[videoPath].push(catId);
    _write('videoCategories', mappings);
  }
}

/**
 * One write for many videos (Library > Select > Assign category, TODO triage
 * 2026-11-23): one assignCategory per video rewrote config.json each time,
 * 7-14 ms apiece, so seconds for a few hundred. Same rule per video as
 * assignCategory: added once, never duplicated.
 */
function assignCategoryToVideos(videoPaths, catId) {
  if (!Array.isArray(videoPaths) || typeof catId !== 'string' || !catId) return;
  const mappings = conf.get('videoCategories') || {};
  let changed = false;
  for (const videoPath of videoPaths) {
    if (typeof videoPath !== 'string' || !videoPath) continue;
    if (!mappings[videoPath]) mappings[videoPath] = [];
    if (!mappings[videoPath].includes(catId)) {
      mappings[videoPath].push(catId);
      changed = true;
    }
  }
  if (changed) _write('videoCategories', mappings);
}

function unassignCategory(videoPath, catId) {
  const mappings = conf.get('videoCategories') || {};
  if (mappings[videoPath]) {
    mappings[videoPath] = mappings[videoPath].filter((id) => id !== catId);
    if (mappings[videoPath].length === 0) delete mappings[videoPath];
    _write('videoCategories', mappings);
  }
}

function getVideoCategories(videoPath) {
  const mappings = conf.get('videoCategories') || {};
  return mappings[videoPath] || [];
}

function getVideosByCategory(catId) {
  const mappings = conf.get('videoCategories') || {};
  const paths = [];
  for (const [path, catIds] of Object.entries(mappings)) {
    if (catIds.includes(catId)) paths.push(path);
  }
  return paths;
}

// --- Migration helper (direct conf access for root-level keys) ---

function isMigrated() {
  return conf.get('_migrated') === true;
}

function migrateFromLegacy(legacyData) {
  if (!legacyData || typeof legacyData !== 'object') return;

  // Settings
  const settingKeys = ['handy', 'player', 'backend', 'library'];
  for (const key of settingKeys) {
    if (legacyData[key] && typeof legacyData[key] === 'object') {
      for (const [subKey, value] of Object.entries(legacyData[key])) {
        _write(`settings.${key}.${subKey}`, value);
      }
    }
  }

  // Playlists
  if (Array.isArray(legacyData.playlists)) {
    const valid = legacyData.playlists
      .filter((p) => p && p.id && p.name)
      .map((p) => ({
        id: p.id,
        name: p.name,
        createdAt: p.createdAt || Date.now(),
        videoPaths: Array.isArray(p.videoPaths) ? p.videoPaths : [],
      }));
    _write('playlists', valid);
  }

  // Categories
  if (Array.isArray(legacyData.categories)) {
    const valid = legacyData.categories
      .filter((c) => c && c.id && c.name)
      .map((c) => ({
        id: c.id,
        name: c.name,
        color: c.color || '#3498db',
      }));
    _write('categories', valid);
  }

  // Video category mappings
  if (legacyData.videoCategories && typeof legacyData.videoCategories === 'object') {
    const clean = {};
    for (const [path, catIds] of Object.entries(legacyData.videoCategories)) {
      if (Array.isArray(catIds) && catIds.length > 0) {
        clean[path] = catIds;
      }
    }
    _write('videoCategories', clean);
  }

  _write('_migrated', true);
}

module.exports = {
  DEFAULTS,
  applyDefaults,
  initStore,
  appliedMigrations,
  preloadModule,
  subscribe,
  getAll,
  getSetting,
  setSetting,
  replaceData,
  addRecentFile,
  getPlaylists,
  getPlaylist,
  addPlaylist,
  deletePlaylist,
  FAVOURITES_PLAYLIST_ID,
  ensureFavouritesPlaylist,
  cleanFollowRule,
  setPlaylistFollow,
  setPlaylistExcluded,
  renamePlaylist,
  setPlaylistLoop,
  setPlaylistShuffle,
  setPlaylistBalance,
  setPlaylistPreferUnwatched,
  addVideoToPlaylist,
  removeVideoFromPlaylist,
  addVideosToPlaylist,
  removeVideosFromPlaylist,
  setPlaylistVideoPaths,
  getCategories,
  addCategory,
  deleteCategory,
  renameCategory,
  setCategoryIcon,
  setCategoryColor,
  assignCategory,
  assignCategoryToVideos,
  unassignCategory,
  getVideoCategories,
  getVideosByCategory,
  isMigrated,
  migrateFromLegacy,
};
