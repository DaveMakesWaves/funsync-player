// ConnectionPanel — UI for connecting to Handy or Buttplug.io devices

import { PATTERN_TYPES, DEFAULT_PATTERN, sampleMotion } from '../js/motion-source.js';
import { icon, X, Info, Eye, EyeOff } from '../js/icons.js';
import { t } from '../js/i18n.js';
import {
  classifyTransport,
  computeSuggestedOffset,
  DEVICE_OFFSET_PRESETS,
} from '../js/auto-offset.js';
import { eventBus } from '../js/event-bus.js';
import { showToast } from '../js/toast.js';
import { medianLatency, isApplicableLatency, clampToOffsetRange } from '../js/latency-sample.js';
import { createRangePreview } from '../js/range-preview.js';
import { createVideoSyncOffsetRow } from './video-sync-offset-row.js';
import { VIDEO_SYNC_OFFSET_DEVICE_SIGN } from '../js/video-sync-offset.js';
import { describeConnectFailure } from '../js/connect-failure-reason.js';
import { GO_HOME_MOVE_MS } from '../js/tcode-sync.js';
import { MIN_PLAUSIBLE_BLE_RTT_MS } from '../js/bt-sync-test.js';

/** Probes per "Measure" press. Odd, so the median is a real sample. */
const LATENCY_SAMPLE_COUNT = 5;
// Travel time for a live range-preview jog. Long enough that a stroker moves
// smoothly rather than slamming into the end stop, short enough to still read
// as a response to the drag. Comfortably above the preview rate limit, so a
// held slider produces continuous motion instead of a stutter of short hops.
const PREVIEW_MOVE_MS = 250;
// TCode v0.3 axes exposed in the Axis Ranges UI. Naming + type match the
// multi-axis spec module (renderer/js/multi-axis.js) and the official TCode
// specification. L0 is the main stroke; R0-R2 are rotation, V* are vibration,
// A0 is the first auxiliary channel (typically a valve/aux output on the SR6).
// Order matters — rendered top→bottom.
// Kinematic axis names (Surge/Sway/Twist/Roll/Pitch/Vibe/Lube/Pump/Suction/Valve)
// are international protocol-standard TCode terminology — kept literal in every
// locale so users recognise them across scripts, forums, and other tools.
// Only L0's "Stroke (main)" label is app-flavour framing and gets translated.
// Channels match MultiFunPlayer's TCode v0.3 profile — see AXIS_DEFINITIONS in
// multi-axis.js and [[Device Specs]] in the vault. Corrected 2026-08-16: suction
// was on V2 (a channel no TCode device registers) and lube shared V1 with pump.
const TCODE_UI_AXES = [
  { tcode: 'L0', labelKey: 'connection.tcode.l0Label', type: 'linear'  },
  { tcode: 'L1', label: 'Surge / Forward', type: 'linear'  },
  { tcode: 'L2', label: 'Sway / Left',     type: 'linear'  },
  { tcode: 'R0', label: 'Twist / Yaw',     type: 'rotate'  },
  { tcode: 'R1', label: 'Roll',            type: 'rotate'  },
  { tcode: 'R2', label: 'Pitch',           type: 'rotate'  },
  { tcode: 'V0', label: 'Vibe',            type: 'vibrate' },
  { tcode: 'V1', label: 'Pump',            type: 'vibrate' },
  { tcode: 'A0', label: 'Valve',           type: 'linear'  },
  { tcode: 'A1', label: 'Suck / Suction',  type: 'vibrate' },
  { tcode: 'A2', label: 'Lube',            type: 'vibrate' },
];

export class ConnectionPanel {
  constructor({ handyManager, buttplugManager, buttplugSync, tcodeManager, tcodeSync, autoblowManager, autoblowSync, vrBridge, settings, onResyncComplete, onButtplugResync, onHandyCutoffChanged, onHandyInvertChanged, audienceBridge, getVideoSyncOffset, onVideoSyncOffsetChange, onTCodeGoHome, estimAudio, getEstimNow }) {
    this._onTCodeGoHome = typeof onTCodeGoHome === 'function' ? onTCodeGoHome : null;
    // E-stim audio (lr_x3, 2026-12-11): the engine and the loaded video's e-stim file, for the E-stim tab.
    this.estimAudio = estimAudio || null;
    this.getEstimNow = typeof getEstimNow === 'function' ? getEstimNow : null;
    this._estimPanel = null;
    this.handy = handyManager;
    this.buttplug = buttplugManager || null;
    this.buttplugSync = buttplugSync || null;
    this.tcodeManager = tcodeManager || null;
    this.tcodeSync = tcodeSync || null;
    this.autoblowManager = autoblowManager || null;
    this.autoblowSync = autoblowSync || null;
    this.vrBridge = vrBridge || null;
    this.audienceBridge = audienceBridge || null;
    this.settings = settings;
    // Called after the Re-sync time button completes a successful sync.
    // App wires this to hsspStop + hsspPlay at the current video position
    // so the device is left in a clean HSSP state. Without it, the SDK's
    // `.sync()` routine can leave the device in maintenance mode and
    // subsequent pause / setScript / next-video commands silently fail.
    // Community-reported bug 2026-06-01: "after Re-sync time, script
    // doesn't pause when video pauses, doesn't switch on new video".
    this.onResyncComplete = onResyncComplete || null;
    // Called by the Buttplug "Reload script" button. App re-arms the
    // Buttplug sync engine at the current video position. Returns true
    // if a device was available to re-arm. Optional.
    this.onButtplugResync = onButtplugResync || null;
    // Called when the Handy output-limits (cutoff) sliders change. App
    // wires this to push the new clamp into the per-tick HDSP engine
    // (HSSP picks it up on the next upload). Optional.
    this.onHandyCutoffChanged = onHandyCutoffChanged || null;
    // Called when the Handy invert checkbox changes (app.js
    // `_onHandyInvertChanged`). Optional.
    this.onHandyInvertChanged = onHandyInvertChanged || null;
    // Sync tab "This video" row (#380): app.js `_videoSyncOffsetState` /
    // `_setVideoSyncOffset`. Optional; without them the row never shows.
    this.getVideoSyncOffset = getVideoSyncOffset || null;
    this.onVideoSyncOffsetChange = onVideoSyncOffsetChange || null;
    this._videoSyncOffsetRow = null;
    this._panel = null;
    this._visible = false;
    this._activeTab = 'handy'; // 'handy' | 'buttplug'
    // The status each device tab last showed, so a language switch can
    // re-draw it in the new locale (see `_replayStatus`).
    this._lastStatus = { handy: null, buttplug: null, tcode: null, autoblow: null };
    // What the last failed T-Code / Autoblow connect reported (onError), raw,
    // so its reason is re-worded in a new language too (FT-060).
    this._connectFailure = { tcode: null, autoblow: null };

    // Live range preview (stingray, 2026-08-24): "is it possible when
    // adjusting the range sliders when no video is playing or paused to have
    // the device react in real time? I use the feedback of realtime to
    // determine the position of the device. It's useful when switching to a
    // different sleeve and adjusting the position."
    //
    // Dragging a range boundary jogs the device to that boundary, so you can
    // see where the sleeve actually sits instead of loading a script to find
    // out. Rate-limited — `input` fires per pixel and no device wants that.
    // Every send goes through a path that refuses while playback is running,
    // so this cannot fight the scheduler.
    this._rangePreview = createRangePreview((fn) => fn());

    this._createPanel();
    this._bindEvents();
    this._loadSavedSettings();

    // Initial tab LED state — all four start "not connected" so the
    // strip reads the correct neutral state on first show. Real status
    // updates flow in via SDK callbacks once auto-connect kicks off.
    this._setTabLedState('handy', 'disconnected');
    this._setTabLedState('buttplug', 'disconnected');
    this._setTabLedState('tcode', 'disconnected');
    this._setTabLedState('autoblow', 'disconnected');
    this._setTabLedState('estim', 'disconnected');
    if (this.estimAudio) {
      this._offEstim = this.estimAudio.onEvent(() => this._updateEstimLed());
      this._updateEstimLed();
    }
  }

  /** The E-stim tab's LED follows the engine, mounted or not. */
  _updateEstimLed() {
    const st = this.estimAudio?.status || 'off';
    const map = { ready: 'connected', checking: 'connecting', missing: 'error', error: 'error' };
    this._setTabLedState('estim', map[st] || 'disconnected');
  }

  _createPanel() {
    this._panel = document.createElement('div');
    this._panel.className = 'connection-panel';
    this._panel.hidden = true;
    this._panel.setAttribute('role', 'dialog');
    this._panel.setAttribute('aria-modal', 'true');
    this._panel.setAttribute('aria-labelledby', 'connection-panel__title');

    this._panel.innerHTML = `
      <div class="connection-panel__header">
        <h2 id="connection-panel__title" class="connection-panel__title" data-i18n="connection.title">${_esc(t('connection.title'))}</h2>
        <button class="connection-panel__close control-btn" data-i18n-aria-label="connection.closeAria" aria-label="${_esc(t('connection.closeAria'))}"><i data-lucide="x"></i></button>
      </div>
      <div class="connection-panel__tabs" role="tablist" data-i18n-aria-label="connection.tabsAria" aria-label="${_esc(t('connection.tabsAria'))}">
        <button class="connection-panel__tab connection-panel__tab--active" role="tab" id="connection-panel__tab-btn-handy" aria-selected="true" aria-controls="tab-handy" data-tab="handy">
          <span class="connection-panel__tab-led" data-tab-led="handy" aria-hidden="true"></span>
          <span class="connection-panel__tab-label">Handy</span>
        </button>
        <button class="connection-panel__tab" role="tab" id="connection-panel__tab-btn-buttplug" aria-selected="false" aria-controls="tab-buttplug" data-tab="buttplug" tabindex="-1">
          <span class="connection-panel__tab-led" data-tab-led="buttplug" aria-hidden="true"></span>
          <span class="connection-panel__tab-label">Buttplug.io</span>
        </button>
        <button class="connection-panel__tab" role="tab" id="connection-panel__tab-btn-tcode" aria-selected="false" aria-controls="tab-tcode" data-tab="tcode" tabindex="-1">
          <span class="connection-panel__tab-led" data-tab-led="tcode" aria-hidden="true"></span>
          <span class="connection-panel__tab-label">TCode</span>
        </button>
        <button class="connection-panel__tab" role="tab" id="connection-panel__tab-btn-autoblow" aria-selected="false" aria-controls="tab-autoblow" data-tab="autoblow" tabindex="-1">
          <span class="connection-panel__tab-led" data-tab-led="autoblow" aria-hidden="true"></span>
          <span class="connection-panel__tab-label">Autoblow</span>
        </button>
        <button class="connection-panel__tab" role="tab" id="connection-panel__tab-btn-estim" aria-selected="false" aria-controls="tab-estim" data-tab="estim" tabindex="-1">
          <span class="connection-panel__tab-led" data-tab-led="estim" aria-hidden="true"></span>
          <span class="connection-panel__tab-label" data-i18n="connection.estim.tab">${_esc(t('connection.estim.tab'))}</span>
        </button>
        <button class="connection-panel__tab" role="tab" id="connection-panel__tab-btn-audience" aria-selected="false" aria-controls="tab-audience" data-tab="audience" tabindex="-1">
          <span class="connection-panel__tab-led" data-tab-led="audience" aria-hidden="true"></span>
          <span class="connection-panel__tab-label" data-i18n="audience.tab.label">${_esc(t('audience.tab.label'))}</span>
        </button>
        <button class="connection-panel__tab" role="tab" id="connection-panel__tab-btn-sync" aria-selected="false" aria-controls="tab-sync" data-tab="sync" tabindex="-1">
          <span class="connection-panel__tab-label" data-i18n="connection.tabSync">${_esc(t('connection.tabSync'))}</span>
        </button>
      </div>

      <div class="connection-panel__tab-content" id="tab-handy" role="tabpanel" aria-labelledby="connection-panel__tab-btn-handy">

      <div class="connection-panel__status">
        <span class="connection-panel__led" id="connection-led"></span>
        <span class="connection-panel__status-text" id="connection-status-text" data-i18n="connection.status.notConnected">${_esc(t('connection.status.notConnected'))}</span>
      </div>

      <div class="connection-panel__form">
        <label for="connection-key-input" class="connection-panel__label" data-i18n="connection.handy.connectionKey">${_esc(t('connection.handy.connectionKey'))}</label>
        <div class="connection-panel__input-row">
          <!-- Masked by default: the key is a password, and this tab ends up in
               screenshots, screen shares and streams (privacy, Handy session
               2026-11-17, also in v0.9.2). The eye shows it; hide() masks it
               again. Paste and Enter work the same either way. -->
          <input type="password" id="connection-key-input"
                 class="connection-panel__input"
                 autocomplete="off" spellcheck="false" autocapitalize="off"
                 data-i18n-placeholder="connection.handy.connectionKeyPlaceholder"
                 placeholder="${_esc(t('connection.handy.connectionKeyPlaceholder'))}"
                 maxlength="32"
                 data-i18n-aria-label="connection.handy.connectionKeyAria"
                 aria-label="${_esc(t('connection.handy.connectionKeyAria'))}">
          <button type="button" id="btn-connection-key-reveal" class="connection-panel__btn connection-panel__btn--utility"
                  aria-controls="connection-key-input" aria-pressed="false"
                  data-reveal-show="connection.handy.showKey" data-reveal-hide="connection.handy.hideKey"
                  data-i18n-aria-label="connection.handy.showKey" aria-label="${_esc(t('connection.handy.showKey'))}"
                  data-i18n-title="connection.handy.showKey" title="${_esc(t('connection.handy.showKey'))}"></button>
          <button id="btn-connect" class="connection-panel__btn" data-i18n="connection.btn.connect">${_esc(t('connection.btn.connect'))}</button>
          <!-- Shown only when the connection is in a bad state. A retry is
               useless noise while things work, and the one moment you want it
               is the moment there was previously nothing to click. -->
          <button id="btn-reconnect" class="connection-panel__btn connection-panel__btn--secondary" hidden data-i18n="connection.btn.reconnect" data-i18n-title="connection.btn.reconnectHint" title="${_esc(t('connection.btn.reconnectHint'))}">${_esc(t('connection.btn.reconnect'))}</button>
        </div>
      </div>

      <div class="connection-panel__info" id="device-info-section" hidden>
        <div class="connection-panel__info-row">
          <span data-i18n="connection.handy.firmware">${_esc(t('connection.handy.firmware'))}</span>
          <span id="device-firmware">—</span>
        </div>
        <div class="connection-panel__info-row">
          <span data-i18n="connection.handy.model">${_esc(t('connection.handy.model'))}</span>
          <span id="device-model">—</span>
        </div>
        <div class="connection-panel__info-row">
          <span data-i18n="connection.handy.rtd">${_esc(t('connection.handy.rtd'))}</span>
          <span id="device-rtd">—</span>
        </div>
        <div id="firmware-warning" class="connection-panel__warning" hidden data-i18n="connection.handy.firmwareUpdate">
          ${_esc(t('connection.handy.firmwareUpdate'))}
        </div>
      </div>

      <div class="connection-panel__sync" id="sync-section" hidden>
        <button id="btn-resync" class="connection-panel__btn connection-panel__btn--secondary" data-i18n="connection.btn.resync">
          ${_esc(t('connection.btn.resync'))}
        </button>
        <span id="sync-quality" class="connection-panel__sync-quality"></span>
      </div>

      <div class="connection-panel__section" id="offset-section" hidden>
        <label class="connection-panel__section-label" data-i18n="connection.handy.syncOffset">${_esc(t('connection.handy.syncOffset'))}</label>
        <div class="connection-panel__offset-row">
          <input type="range" class="connection-panel__offset-slider" id="offset-slider"
                 min="-1000" max="1000" step="10" value="0"
                 data-i18n-aria-label="connection.handy.offsetSliderAria"
                 aria-label="${_esc(t('connection.handy.offsetSliderAria'))}">
          <input type="number" class="connection-panel__offset-number" id="offset-number"
                 min="-1000" max="1000" step="10" value="0"
                 data-i18n-aria-label="connection.handy.offsetValueAria"
                 aria-label="${_esc(t('connection.handy.offsetValueAria'))}">
          <span class="connection-panel__offset-unit">ms</span>
        </div>
      </div>

      <div class="connection-panel__section" id="stroke-section" hidden>
        <label class="connection-panel__section-label" data-i18n="connection.handy.strokeRange">${_esc(t('connection.handy.strokeRange'))}</label>
        <div class="connection-panel__stroke-container">
          <span class="connection-panel__stroke-value" id="stroke-min-val">0</span>
          <div class="connection-panel__stroke-track-wrapper">
            <div class="connection-panel__stroke-track"></div>
            <div class="connection-panel__stroke-fill" id="stroke-fill"></div>
            <input type="range" class="connection-panel__stroke-input" id="stroke-min-slider"
                   min="0" max="100" value="0"
                   data-i18n-aria-label="connection.handy.strokeMinAria"
                   aria-label="${_esc(t('connection.handy.strokeMinAria'))}">
            <input type="range" class="connection-panel__stroke-input" id="stroke-max-slider"
                   min="0" max="100" value="100"
                   data-i18n-aria-label="connection.handy.strokeMaxAria"
                   aria-label="${_esc(t('connection.handy.strokeMaxAria'))}">
          </div>
          <span class="connection-panel__stroke-value" id="stroke-max-val">100</span>
        </div>
        <button id="btn-reset-stroke" class="connection-panel__btn connection-panel__btn--reset" data-i18n="connection.btn.resetStroke">
          ${_esc(t('connection.btn.resetStroke'))}
        </button>

        <!-- Invert (#276 alvinchris, #390 lonelyuber): flips the stroke,
             pos -> 100 - pos. Same control as Buttplug's per-device Invert.
             Baked into the HSSP upload before the output limits; live for
             HDSP. Persisted to handy.inverted (default off). -->
        <label class="connection-panel__device-toggle" style="margin-top:12px;display:flex;align-items:center;gap:6px">
          <input type="checkbox" id="handy-invert-toggle">
          <span data-i18n="connection.handy.invert">${_esc(t('connection.handy.invert'))}</span>
        </label>
        <div class="connection-panel__setting-hint" data-i18n="connection.handy.invertHint">${_esc(t('connection.handy.invertHint'))}</div>

        <!-- Output limits (cutoff): a HARD floor/ceiling clamp, distinct
             from Stroke range above. Stroke range REMAPS the script into a
             window; Output limits PIN out-of-band positions to the boundary
             and leave the rest untouched ("commands below 20 are ignored").
             Applies on the next video load / variant switch (same as the
             Range Extender — HSSP bakes it into the uploaded script). -->
        <label class="connection-panel__section-label" style="margin-top:12px" data-i18n="connection.handy.outputLimits">${_esc(t('connection.handy.outputLimits'))}</label>
        <div class="connection-panel__device-safety">
          <span class="connection-panel__tcode-range-label" data-i18n="connection.handy.cutoffMin">${_esc(t('connection.handy.cutoffMin'))}</span>
          <input type="range" id="handy-cutoff-min-slider" min="0" max="99" value="0"
                 class="connection-panel__safety-slider"
                 data-i18n-aria-label="connection.handy.cutoffMinAria"
                 aria-label="${_esc(t('connection.handy.cutoffMinAria'))}">
          <span class="connection-panel__tcode-range-label" data-i18n="connection.handy.cutoffMax">${_esc(t('connection.handy.cutoffMax'))}</span>
          <input type="range" id="handy-cutoff-max-slider" min="1" max="100" value="100"
                 class="connection-panel__safety-slider"
                 data-i18n-aria-label="connection.handy.cutoffMaxAria"
                 aria-label="${_esc(t('connection.handy.cutoffMaxAria'))}">
          <span class="connection-panel__safety-value" id="handy-cutoff-val">0-100%</span>
        </div>
        <div class="connection-panel__setting-hint" data-i18n="connection.handy.cutoffHint">${_esc(t('connection.handy.cutoffHint'))}</div>
      </div>

      </div><!-- end tab-handy -->

      <div class="connection-panel__tab-content" id="tab-buttplug" role="tabpanel" aria-labelledby="connection-panel__tab-btn-buttplug" hidden>

      <div class="connection-panel__status">
        <span class="connection-panel__led" id="bp-connection-led"></span>
        <span class="connection-panel__status-text" id="bp-connection-status-text" data-i18n="connection.status.notConnected">${_esc(t('connection.status.notConnected'))}</span>
      </div>

      <div class="connection-panel__form">
        <label for="bp-port-input" class="connection-panel__label" data-i18n="connection.buttplug.port">${_esc(t('connection.buttplug.port'))}</label>
        <div class="connection-panel__input-row">
          <input type="number" id="bp-port-input"
                 class="connection-panel__input"
                 value="12345" min="1024" max="65535"
                 data-i18n-aria-label="connection.buttplug.portAria"
                 aria-label="${_esc(t('connection.buttplug.portAria'))}">
          <button id="btn-bp-connect" class="connection-panel__btn" data-i18n="connection.btn.connect">${_esc(t('connection.btn.connect'))}</button>
        </div>
      </div>

      <div class="connection-panel__info" id="bp-device-section" hidden>
        <div class="connection-panel__section-label" data-i18n="connection.buttplug.devices">${_esc(t('connection.buttplug.devices'))}</div>
        <div id="bp-device-list" class="connection-panel__device-list">
          <div class="connection-panel__no-devices" data-i18n="connection.buttplug.noDevices">${_esc(t('connection.buttplug.noDevices'))}</div>
        </div>
        <button id="btn-bp-scan" class="connection-panel__btn connection-panel__btn--secondary" data-i18n="connection.btn.scan">
          ${_esc(t('connection.btn.scan'))}
        </button>
        <button id="btn-bp-resync" class="connection-panel__btn connection-panel__btn--secondary" data-i18n="connection.btn.reloadScript" data-i18n-title="connection.buttplug.reloadHint" title="${_esc(t('connection.buttplug.reloadHint'))}">
          ${_esc(t('connection.btn.reloadScript'))}
        </button>
        <div class="connection-panel__hint" id="bp-resync-status" aria-live="polite"></div>
      </div>

      <!-- Output tuning. Moved here from Settings ▸ Playback (2026-08-05):
           these only mean anything with a Buttplug device connected, and
           every comparable per-device setting for the Handy, T-Code and
           Autoblow already lives in this panel. -->
      <div class="connection-panel__form">
        <div class="connection-panel__section-label" data-i18n="connection.buttplug.tuning">${_esc(t('connection.buttplug.tuning'))}</div>

        <label class="connection-panel__label" for="bp-linear-strategy" data-i18n="settingsPanel.playback.fieldStrategy">${_esc(t('settingsPanel.playback.fieldStrategy'))}</label>
        <select id="bp-linear-strategy" class="connection-panel__input" aria-describedby="bp-tuning-hint">
          <option value="action-boundary" data-i18n="settingsPanel.playback.strategyActionBoundary">${_esc(t('settingsPanel.playback.strategyActionBoundary'))}</option>
          <option value="interpolated" data-i18n="settingsPanel.playback.strategyInterpolated">${_esc(t('settingsPanel.playback.strategyInterpolated'))}</option>
        </select>

        <div id="bp-lookahead-row">
          <label class="connection-panel__label" for="bp-lookahead" data-i18n="settingsPanel.playback.fieldLookahead">${_esc(t('settingsPanel.playback.fieldLookahead'))}</label>
          <!-- Up to 500 ms, as far as the engine goes: a Bluetooth round trip can be longer than 200 ms (brokenobj #431, 2026-11-22). -->
          <input type="range" id="bp-lookahead" class="connection-panel__input" min="0" max="500" value="60" step="10" aria-describedby="bp-tuning-hint">
          <span id="bp-lookahead-val" class="connection-panel__hint">60ms</span>
        </div>

        <div id="bp-min-stroke-row">
          <label class="connection-panel__label" for="bp-min-stroke" data-i18n="settingsPanel.playback.fieldMinStroke">${_esc(t('settingsPanel.playback.fieldMinStroke'))}</label>
          <input type="range" id="bp-min-stroke" class="connection-panel__input" min="0" max="200" value="60" step="10" aria-describedby="bp-tuning-hint">
          <span id="bp-min-stroke-val" class="connection-panel__hint">60ms</span>
        </div>

        <div class="connection-panel__hint" id="bp-tuning-hint">${_esc(t('settingsPanel.playback.bpHint'))}</div>

        <!-- The Bluetooth sync test (brokenobj #431, 2026-11-23): measure the
             delay through Intiface, then feel it against a flash and set the offset. -->
        <div class="connection-panel__setting-row bp-sync-test-row">
          <span class="connection-panel__setting-label" data-i18n="connection.syncTest.rowLabel">${_esc(t('connection.syncTest.rowLabel'))}</span>
          <button id="bp-sync-test-btn" type="button" class="connection-panel__action connection-panel__action--utility" aria-haspopup="dialog" data-i18n="connection.syncTest.open">${_esc(t('connection.syncTest.open'))}</button>
        </div>
        <div class="connection-panel__hint" data-i18n="connection.syncTest.rowHint">${_esc(t('connection.syncTest.rowHint'))}</div>

        <!-- Hybrid during a hold (EroScripts #434, 2026-11-23): its position
             part fades to off when the script stands still. Off by default:
             Hybrid keeps a base level, as its help says. Speed is already
             off during a hold. -->
        <label class="connection-panel__device-toggle" style="margin-top:12px;display:flex;align-items:center;gap:6px">
          <input type="checkbox" id="bp-hybrid-hold-fade" aria-describedby="bp-hybrid-hold-fade-hint">
          <span data-i18n="connection.buttplug.hybridHoldFade">${_esc(t('connection.buttplug.hybridHoldFade'))}</span>
        </label>
        <div class="connection-panel__setting-hint" id="bp-hybrid-hold-fade-hint" data-i18n="connection.buttplug.hybridHoldFadeHint">${_esc(t('connection.buttplug.hybridHoldFadeHint'))}</div>
      </div>

      </div><!-- end tab-buttplug -->

      <div class="connection-panel__tab-content" id="tab-tcode" role="tabpanel" aria-labelledby="connection-panel__tab-btn-tcode" hidden>

      <div class="connection-panel__status">
        <span class="connection-panel__led" id="tcode-led"></span>
        <span class="connection-panel__status-text" id="tcode-status-text" data-i18n="connection.status.notConnected">${_esc(t('connection.status.notConnected'))}</span>
      </div>

      <div class="connection-panel__form">
        <label class="connection-panel__label" data-i18n="connection.tcode.transport">${_esc(t('connection.tcode.transport'))}</label>
        <select id="tcode-transport-select" class="connection-panel__input" data-i18n-aria-label="connection.tcode.transportAria" aria-label="${_esc(t('connection.tcode.transportAria'))}">
          <option value="serial" selected data-i18n="connection.tcode.transportSerial">${_esc(t('connection.tcode.transportSerial'))}</option>
          <option value="udp" data-i18n="connection.tcode.transportUdp">${_esc(t('connection.tcode.transportUdp'))}</option>
          <option value="websocket" data-i18n="connection.tcode.transportWs">${_esc(t('connection.tcode.transportWs'))}</option>
        </select>

        <div id="tcode-serial-fields" class="connection-panel__transport-fields">
          <label class="connection-panel__label" style="margin-top:8px" data-i18n="connection.tcode.serialPort">${_esc(t('connection.tcode.serialPort'))}</label>
          <div class="connection-panel__input-row">
            <select id="tcode-port-select" class="connection-panel__input" style="flex:1" data-i18n-aria-label="connection.tcode.serialPortAria" aria-label="${_esc(t('connection.tcode.serialPortAria'))}"></select>
            <button id="tcode-refresh-btn" class="connection-panel__action connection-panel__action--utility" data-i18n-title="connection.tcode.refreshPortsTitle" title="${_esc(t('connection.tcode.refreshPortsTitle'))}" data-i18n-aria-label="connection.tcode.refreshPortsAria" aria-label="${_esc(t('connection.tcode.refreshPortsAria'))}">↻</button>
          </div>

          <label class="connection-panel__label" style="margin-top:8px" data-i18n="connection.tcode.baudRate">${_esc(t('connection.tcode.baudRate'))}</label>
          <select id="tcode-baud-select" class="connection-panel__input" data-i18n-aria-label="connection.tcode.baudRateAria" aria-label="${_esc(t('connection.tcode.baudRateAria'))}">
            <option value="9600">9600</option>
            <option value="19200">19200</option>
            <option value="38400">38400</option>
            <option value="57600">57600</option>
            <option value="115200" selected>115200</option>
            <option value="250000">250000</option>
          </select>
        </div>

        <div id="tcode-udp-fields" class="connection-panel__transport-fields" hidden>
          <label for="tcode-udp-host" class="connection-panel__label" style="margin-top:8px" data-i18n="connection.tcode.host">${_esc(t('connection.tcode.host'))}</label>
          <input id="tcode-udp-host" type="text" class="connection-panel__input"
                 placeholder="192.168.1.42" data-i18n-aria-label="connection.tcode.hostAria" aria-label="${_esc(t('connection.tcode.hostAria'))}">
          <label for="tcode-udp-port" class="connection-panel__label" style="margin-top:8px" data-i18n="connection.tcode.port">${_esc(t('connection.tcode.port'))}</label>
          <input id="tcode-udp-port" type="number" class="connection-panel__input"
                 min="1" max="65535" placeholder="8080" data-i18n-aria-label="connection.tcode.portAria" aria-label="${_esc(t('connection.tcode.portAria'))}">
        </div>

        <div id="tcode-ws-fields" class="connection-panel__transport-fields" hidden>
          <label for="tcode-ws-url" class="connection-panel__label" style="margin-top:8px" data-i18n="connection.tcode.wsUrl">${_esc(t('connection.tcode.wsUrl'))}</label>
          <input id="tcode-ws-url" type="text" class="connection-panel__input"
                 placeholder="ws://192.168.1.42:81" data-i18n-aria-label="connection.tcode.wsUrlAria" aria-label="${_esc(t('connection.tcode.wsUrlAria'))}">
          <div class="connection-panel__hint" style="margin-top:4px;font-size:11px;color:var(--text-secondary)" data-i18n="connection.tcode.wsHint">
            ${_esc(t('connection.tcode.wsHint'))}
          </div>
        </div>

        <label class="connection-panel__label" style="margin-top:8px" data-i18n="connection.tcode.precision">${_esc(t('connection.tcode.precision'))}</label>
        <select id="tcode-precision-select" class="connection-panel__input" data-i18n-aria-label="connection.tcode.precisionAria" aria-label="${_esc(t('connection.tcode.precisionAria'))}">
          <option value="3" selected data-i18n="settings.tcodePrecision3">${_esc(t('settings.tcodePrecision3'))}</option>
          <option value="4" data-i18n="settings.tcodePrecision4">${_esc(t('settings.tcodePrecision4'))}</option>
        </select>

        <label class="connection-panel__label" style="margin-top:8px" data-i18n="connection.tcode.updateRate">${_esc(t('connection.tcode.updateRate'))}</label>
        <select id="tcode-update-rate-select" class="connection-panel__input" data-i18n-aria-label="connection.tcode.updateRateAria" aria-label="${_esc(t('connection.tcode.updateRateAria'))}">
          <option value="25">25 Hz</option>
          <option value="33">33 Hz</option>
          <option value="50">50 Hz</option>
          <option value="60" selected>60 Hz</option>
        </select>
        <div class="connection-panel__hint" style="margin-top:4px;font-size:11px;color:var(--text-secondary)" data-i18n="connection.tcode.updateRateHint">
          ${_esc(t('connection.tcode.updateRateHint'))}
        </div>

        <div class="connection-panel__input-row" style="margin-top:10px">
          <button id="tcode-connect-btn" class="connection-panel__btn" style="flex:1" data-i18n="connection.btn.connect">${_esc(t('connection.btn.connect'))}</button>
          <button type="button" id="tcode-home-btn" class="connection-panel__btn connection-panel__btn--utility" hidden
                  data-i18n="connection.tcode.goHome"
                  data-i18n-title="connection.tcode.goHomeTitle" title="${_esc(t('connection.tcode.goHomeTitle'))}">${_esc(t('connection.tcode.goHome'))}</button>
        </div>
      </div>

      <div id="tcode-axis-settings" class="connection-panel__section" hidden>
        <label class="connection-panel__section-label" data-i18n="connection.tcode.axisRanges">${_esc(t('connection.tcode.axisRanges'))}</label>
        <div id="tcode-axis-list"></div>
      </div>

      </div><!-- end tab-tcode -->

      <div class="connection-panel__tab-content" id="tab-autoblow" role="tabpanel" aria-labelledby="connection-panel__tab-btn-autoblow" hidden>

      <div class="connection-panel__status">
        <span class="connection-panel__led" id="ab-led"></span>
        <span class="connection-panel__status-text" id="ab-status-text" data-i18n="connection.status.notConnected">${_esc(t('connection.status.notConnected'))}</span>
      </div>

      <div class="connection-panel__form">
        <label for="ab-token-input" class="connection-panel__label" data-i18n="connection.autoblow.deviceToken">${_esc(t('connection.autoblow.deviceToken'))}</label>
        <div class="connection-panel__input-row">
          <input type="password" id="ab-token-input"
                 class="connection-panel__input"
                 autocomplete="off" spellcheck="false" autocapitalize="off"
                 data-i18n-placeholder="connection.autoblow.deviceTokenPlaceholder"
                 placeholder="${_esc(t('connection.autoblow.deviceTokenPlaceholder'))}"
                 data-i18n-aria-label="connection.autoblow.deviceTokenAria"
                 aria-label="${_esc(t('connection.autoblow.deviceTokenAria'))}">
          <button type="button" id="btn-ab-token-reveal" class="connection-panel__btn connection-panel__btn--utility"
                  aria-controls="ab-token-input" aria-pressed="false"
                  data-reveal-show="connection.autoblow.showToken" data-reveal-hide="connection.autoblow.hideToken"
                  data-i18n-aria-label="connection.autoblow.showToken" aria-label="${_esc(t('connection.autoblow.showToken'))}"
                  data-i18n-title="connection.autoblow.showToken" title="${_esc(t('connection.autoblow.showToken'))}"></button>
          <button id="ab-connect-btn" class="connection-panel__btn" data-i18n="connection.btn.connect">${_esc(t('connection.btn.connect'))}</button>
        </div>
      </div>

      <div id="ab-device-info" class="connection-panel__section" hidden>
        <label class="connection-panel__section-label" data-i18n="connection.autoblow.device">${_esc(t('connection.autoblow.device'))}</label>
        <div class="connection-panel__setting-row">
          <span class="connection-panel__setting-label" data-i18n="connection.autoblow.type">${_esc(t('connection.autoblow.type'))}</span>
          <span id="ab-device-type" class="connection-panel__setting-value">—</span>
        </div>
        <div class="connection-panel__setting-row">
          <span class="connection-panel__setting-label" data-i18n="connection.autoblow.latency">${_esc(t('connection.autoblow.latency'))}</span>
          <span id="ab-latency" class="connection-panel__setting-value">—</span>
          <button id="ab-latency-btn" class="connection-panel__action connection-panel__action--utility" data-i18n="connection.btn.measure">${_esc(t('connection.btn.measure'))}</button>
          <button id="ab-latency-apply" class="connection-panel__action connection-panel__action--utility" data-i18n="connection.btn.applyLatency" hidden>${_esc(t('connection.btn.applyLatency'))}</button>
        </div>
        <div class="connection-panel__setting-row">
          <span class="connection-panel__setting-label" data-i18n="connection.autoblow.offset">${_esc(t('connection.autoblow.offset'))}</span>
          <input type="range" id="ab-offset" min="-1000" max="1000" value="0" class="connection-panel__safety-slider" style="flex:1">
          <span id="ab-offset-value" class="connection-panel__setting-value" style="min-width:40px;text-align:right">0ms</span>
        </div>

        <!-- Stroke range (rescale; es.bucktooth035, EroScripts #514 / #516):
             the whole script squashed into min..max, timings kept. The
             other devices have it (Handy Stroke Range, Buttplug Min / Max,
             T-Code axis ranges); the Autoblow plays an uploaded script, so
             it is baked into the upload before the output limits (app.js
             _autoblowUploadContent) — applies on the next video load. -->
        <label class="connection-panel__section-label" style="margin-top:10px" data-i18n="connection.autoblow.strokeRange">${_esc(t('connection.autoblow.strokeRange'))}</label>
        <div class="connection-panel__device-safety">
          <span class="connection-panel__tcode-range-label" data-i18n="connection.autoblow.rangeMin">${_esc(t('connection.autoblow.rangeMin'))}</span>
          <input type="range" id="ab-range-min-slider" min="0" max="99" value="0"
                 class="connection-panel__safety-slider"
                 data-i18n-aria-label="connection.autoblow.rangeMinAria"
                 aria-label="${_esc(t('connection.autoblow.rangeMinAria'))}">
          <span class="connection-panel__tcode-range-label" data-i18n="connection.autoblow.rangeMax">${_esc(t('connection.autoblow.rangeMax'))}</span>
          <input type="range" id="ab-range-max-slider" min="1" max="100" value="100"
                 class="connection-panel__safety-slider"
                 data-i18n-aria-label="connection.autoblow.rangeMaxAria"
                 aria-label="${_esc(t('connection.autoblow.rangeMaxAria'))}">
          <span class="connection-panel__safety-value" id="ab-range-val">0-100%</span>
        </div>
        <div class="connection-panel__setting-hint" data-i18n="connection.autoblow.rangeHint">${_esc(t('connection.autoblow.rangeHint'))}</div>

        <!-- Output limits (cutoff): hard floor/ceiling clamp. Autoblow is a
             cloud device, so this bakes into the uploaded script — applies
             on the next video load / variant switch. -->
        <label class="connection-panel__section-label" style="margin-top:10px" data-i18n="connection.autoblow.outputLimits">${_esc(t('connection.autoblow.outputLimits'))}</label>
        <div class="connection-panel__device-safety">
          <span class="connection-panel__tcode-range-label" data-i18n="connection.autoblow.cutoffMin">${_esc(t('connection.autoblow.cutoffMin'))}</span>
          <input type="range" id="ab-cutoff-min-slider" min="0" max="99" value="0"
                 class="connection-panel__safety-slider"
                 data-i18n-aria-label="connection.autoblow.cutoffMinAria"
                 aria-label="${_esc(t('connection.autoblow.cutoffMinAria'))}">
          <span class="connection-panel__tcode-range-label" data-i18n="connection.autoblow.cutoffMax">${_esc(t('connection.autoblow.cutoffMax'))}</span>
          <input type="range" id="ab-cutoff-max-slider" min="1" max="100" value="100"
                 class="connection-panel__safety-slider"
                 data-i18n-aria-label="connection.autoblow.cutoffMaxAria"
                 aria-label="${_esc(t('connection.autoblow.cutoffMaxAria'))}">
          <span class="connection-panel__safety-value" id="ab-cutoff-val">0-100%</span>
        </div>
        <div class="connection-panel__setting-hint" data-i18n="connection.autoblow.cutoffHint">${_esc(t('connection.autoblow.cutoffHint'))}</div>
      </div>

      </div><!-- end tab-autoblow -->

      <!-- Audience tab — SCOPE-audience-broadcast.md §3.1. Slim by design:
           info block + status + Create / Bring to front / End Room.
           All viewer management lives in the pop-out window. -->
      <div class="connection-panel__tab-content" id="tab-audience" role="tabpanel" aria-labelledby="connection-panel__tab-btn-audience" hidden>
        <div id="audience-panel-mount"></div>
      </div>

      <!-- E-stim audio (lr_x3, 2026-12-11): estim-audio-panel.js, mounted on first show. -->
      <div class="connection-panel__tab-content" id="tab-estim" role="tabpanel" aria-labelledby="connection-panel__tab-btn-estim" hidden>
        <div id="estim-panel-mount"></div>
      </div>

      <div class="connection-panel__tab-content" id="tab-sync" role="tabpanel" aria-labelledby="connection-panel__tab-btn-sync" hidden>

      <div class="connection-panel__section" style="padding:8px 12px;background:rgba(255,193,7,0.1);border:1px solid rgba(255,193,7,0.3);border-radius:6px;margin-bottom:10px">
        <span style="font-weight:600;color:#ffc107;font-size:11px;letter-spacing:0.5px" data-i18n="connection.sync.experimental">${_esc(t('connection.sync.experimental'))}</span>
        <span style="font-size:11px;opacity:0.85;margin-left:6px" data-i18n="connection.sync.experimentalNote">${_esc(t('connection.sync.experimentalNote'))}</span>
      </div>

      <div class="connection-panel__section">
        <label class="connection-panel__section-label" data-i18n="connection.sync.measuredLatency">${_esc(t('connection.sync.measuredLatency'))}</label>
        <div class="connection-panel__hint" style="margin-bottom:8px;font-size:11px;opacity:0.7" data-i18n="connection.sync.measuredLatencyHint">
          ${_esc(t('connection.sync.measuredLatencyHint'))}
        </div>
        <div class="connection-panel__setting-row">
          <span class="connection-panel__setting-label" data-i18n="connection.sync.vrJitter">${_esc(t('connection.sync.vrJitter'))}</span>
          <span id="sync-vr-jitter" class="connection-panel__setting-value">—</span>
        </div>
        <div class="connection-panel__setting-row">
          <span class="connection-panel__setting-label" data-i18n="connection.sync.handyRtd">${_esc(t('connection.sync.handyRtd'))}</span>
          <span id="sync-handy-rtd" class="connection-panel__setting-value">—</span>
        </div>
        <div class="connection-panel__setting-row">
          <span class="connection-panel__setting-label" data-i18n="connection.sync.vrTransport">${_esc(t('connection.sync.vrTransport'))}</span>
          <span id="sync-vr-transport" class="connection-panel__setting-value">—</span>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-top:6px">
          <button id="sync-refresh-btn" class="connection-panel__action connection-panel__action--utility" data-i18n="connection.btn.refresh">${_esc(t('connection.btn.refresh'))}</button>
        </div>
      </div>

      <div class="connection-panel__section">
        <label class="connection-panel__section-label" data-i18n="connection.sync.perDeviceOffsets">${_esc(t('connection.sync.perDeviceOffsets'))}</label>
        <div class="connection-panel__hint" style="margin-bottom:8px;font-size:11px;opacity:0.7" data-i18n="connection.sync.perDeviceHint">
          ${_esc(t('connection.sync.perDeviceHint'))}
        </div>
        <div id="sync-device-rows"></div>
      </div>

      <!-- "This video" (#380): the playing video's own delta on top of the
           offsets above. Shown only while a library video is loaded. -->
      <div class="connection-panel__section" id="sync-video-offset-section" hidden></div>

      </div><!-- end tab-sync -->

    `;

    // Backdrop. The panel declares aria-modal="true" but had NO backdrop
    // element at all (Dave, 2026-08-07: "background blurs on all modals
    // except device panel"). Every other modal goes through the shared
    // Modal component, which renders `.modal-overlay` — and modern.css
    // blurs that. This panel predates it and centres itself directly, so
    // there was simply nothing behind it to dim or blur, and the page
    // underneath still looked interactive while the panel claimed to be
    // modal. Its own `backdrop-filter` would do nothing: the panel is
    // opaque, so there is no background showing through it to blur.
    this._backdrop = document.createElement('div');
    this._backdrop.className = 'connection-panel__backdrop';
    this._backdrop.hidden = true;
    document.getElementById('app').appendChild(this._backdrop);
    document.getElementById('app').appendChild(this._panel);

    // Replace the <i data-lucide> placeholder with actual SVG
    const closePlaceholder = this._panel.querySelector('.connection-panel__close i[data-lucide]');
    if (closePlaceholder) {
      closePlaceholder.replaceWith(icon(X, { width: 18, height: 18 }));
    }

    // Fullscreen reparenting. The Fullscreen API only paints the
    // fullscreen element and its descendants on the top layer, so a
    // panel attached to `#app` is invisible (and unclickable) while a
    // sibling video is fullscreened — even though `hidden = false`
    // does set correctly. Move the panel into whichever element is
    // currently fullscreened on every fullscreenchange so it lives in
    // the right subtree whether or not it's currently open. On exit,
    // move back to `#app`. Idempotent — re-appending to the same
    // parent is a no-op.
    document.addEventListener('fullscreenchange', () => {
      const target = document.fullscreenElement || document.getElementById('app');
      if (this._panel.parentElement !== target) {
        // Backdrop first so it stays UNDER the panel in DOM order, and
        // moves with it — left behind in #app it would be painted below
        // the fullscreen top layer and simply vanish.
        target.appendChild(this._backdrop);
        target.appendChild(this._panel);
      }
    });
  }

  _bindEvents() {
    // Close button
    this._panel.querySelector('.connection-panel__close').addEventListener('click', () => {
      this.hide();
    });

    // Connect button
    const btnConnect = this._panel.querySelector('#btn-connect');
    const keyInput = this._panel.querySelector('#connection-key-input');

    btnConnect.addEventListener('click', () => this._onConnect());
    keyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this._onConnect();
    });
    // The Handy key and the Autoblow token show only while their eye is on.
    this._bindSecretReveal(keyInput, this._panel.querySelector('#btn-connection-key-reveal'));
    this._bindSecretReveal(
      this._panel.querySelector('#ab-token-input'),
      this._panel.querySelector('#btn-ab-token-reveal'),
    );

    // Re-sync button
    this._panel.querySelector('#btn-resync').addEventListener('click', () => this._onResync());
    this._panel.querySelector('#btn-reconnect')?.addEventListener('click', () => this._onReconnect());

    // Offset slider + number input
    const offsetSlider = this._panel.querySelector('#offset-slider');
    const offsetNumber = this._panel.querySelector('#offset-number');

    offsetSlider.addEventListener('input', (e) => {
      const val = parseInt(e.target.value, 10);
      offsetNumber.value = val;
      this._onOffsetChange(val);
    });

    offsetNumber.addEventListener('change', (e) => {
      const val = Math.max(-1000, Math.min(1000, parseInt(e.target.value, 10) || 0));
      offsetSlider.value = val;
      offsetNumber.value = val;
      this._onOffsetChange(val);
    });

    // Re-render dynamic strings when the active locale changes. The
    // global translatePage() handles all `data-i18n*` attributes in the
    // static markup, but the per-device rows, status text (set via JS
    // textContent), and Sync tab values bypass that path — so refresh
    // them here. Idempotent — re-rendering doesn't lose user state.
    eventBus.on('language:changed', () => {
      try {
        // Translated tab labels (Audience, Sync). Rendered with t() above;
        // they used to be literal English that only translatePage() ever
        // fixed, and nothing runs that after this panel is built at boot,
        // so every other locale saw "Audience" / "Sync" (app test V51).
        for (const el of this._panel.querySelectorAll('.connection-panel__tab-label[data-i18n]')) {
          el.textContent = t(el.getAttribute('data-i18n'));
        }
        // Re-draw status text on all four device tabs in the new locale.
        // Replays the status each tab last SHOWED, checked against the live
        // connection: re-deriving it from `connected` alone turned
        // "Responding slowly" / "Not responding" into "Connected" and
        // "Connection failed" into "Not connected" on a switch (V69).
        if (this.handy) this._updateStatus(this._replayStatus(this._lastStatus.handy, this.handy.connected));
        if (this.buttplug) this._updateButtplugStatus(this._replayStatus(this._lastStatus.buttplug, this.buttplug.connected));
        if (this.tcodeManager) this._updateTCodeStatus(this._replayStatus(this._lastStatus.tcode, this.tcodeManager.connected));
        if (this.autoblowManager) this._updateAutoblowStatus(this._replayStatus(this._lastStatus.autoblow, this.autoblowManager.connected));
        if (this.buttplug?.connected) this._updateButtplugDeviceList();
        // T-Code's "No ports found" placeholder (the only option with no
        // port path), drawn by the last port scan.
        const noPorts = this._panel.querySelector('#tcode-port-select option[value=""]');
        if (noPorts) noPorts.textContent = t('connection.tcode.noPorts');
        if (this._activeTab === 'sync') this._refreshSyncTab();
      } catch (err) {
        console.warn('[ConnectionPanel] language re-render failed:', err.message);
      }
    });

    // Keep the Handy tab slider + Sync tab Handy row in sync with each
    // other. Both write the same `handy.defaultOffset` setting, so
    // whichever the user adjusts, the other one mirrors it without
    // needing a panel rebuild. Without this, each view read its value
    // once at panel-show and showed stale numbers after the user moved
    // the other control — confusing and easy to accidentally double-tune.
    eventBus.on('settings:changed', ({ path, value }) => {
      if (path === 'handy.defaultOffset') {
        if (offsetSlider && String(offsetSlider.value) !== String(value)) {
          offsetSlider.value = value;
        }
        if (offsetNumber && String(offsetNumber.value) !== String(value)) {
          offsetNumber.value = value;
        }
      }
      // The Autoblow tab's slider follows a change made elsewhere: the
      // phone's sync-pill slider, which the device follows since FT-052.
      // It read the saved value once, at build, so it kept showing the old
      // offset, even reopened (block C verifier 2; also in v0.9.2).
      if (path === 'autoblow.offset') {
        const v = Number.isFinite(Number(value)) ? Number(value) : 0;
        const abSlider = this._panel?.querySelector('#ab-offset');
        const abLabel = this._panel?.querySelector('#ab-offset-value');
        if (abSlider && String(abSlider.value) !== String(v)) abSlider.value = String(v);
        if (abLabel) abLabel.textContent = `${v}ms`;
      }
      // Refresh the Sync tab if it's the one being viewed — device
      // offsets or VR offset just changed and the row values (plus the
      // "total effective" hint in VR mode) need to reflect it.
      if (this._activeTab === 'sync' && (
        path === 'handy.defaultOffset'
        || path === 'buttplug.defaultOffset'
        || path === 'tcode.defaultOffset'
        || path === 'vr.offset'
      )) {
        this._refreshSyncTab();
      }
    });

    // A video change, or a "This video" press here or in the VR modal (#380).
    // The device rows' VR totals include the delta, so they re-read it too.
    eventBus.on('videoSyncOffset:changed', () => {
      this._refreshVideoSyncOffsetRow();
      this._panel?.querySelectorAll('#sync-device-rows > *').forEach((r) => r._refreshSyncTotal?.());
    });

    // Stroke range sliders (dual-thumb)
    const minSlider = this._panel.querySelector('#stroke-min-slider');
    const maxSlider = this._panel.querySelector('#stroke-max-slider');
    const minVal = this._panel.querySelector('#stroke-min-val');
    const maxVal = this._panel.querySelector('#stroke-max-val');
    const trackWrapper = this._panel.querySelector('.connection-panel__stroke-track-wrapper');

    // Click anywhere on track to move nearest thumb
    trackWrapper.addEventListener('click', (e) => {
      const rect = trackWrapper.getBoundingClientRect();
      const pct = Math.round(((e.clientX - rect.left) / rect.width) * 100);
      const minV = parseInt(minSlider.value, 10);
      const maxV = parseInt(maxSlider.value, 10);
      const distToMin = Math.abs(pct - minV);
      const distToMax = Math.abs(pct - maxV);

      if (distToMin <= distToMax) {
        const clamped = Math.min(pct, maxV - 1);
        minSlider.value = clamped;
        minVal.textContent = clamped;
        this._updateStrokeFill();
        this._onStrokeChange(clamped, maxV);
      } else {
        const clamped = Math.max(pct, minV + 1);
        maxSlider.value = clamped;
        maxVal.textContent = clamped;
        this._updateStrokeFill();
        this._onStrokeChange(minV, clamped);
      }
    });

    minSlider.addEventListener('input', (e) => {
      let val = parseInt(e.target.value, 10);
      const maxV = parseInt(maxSlider.value, 10);
      if (val >= maxV) {
        val = maxV - 1;
        e.target.value = val;
      }
      minVal.textContent = val;
      this._updateStrokeFill();
      this._onStrokeChange(val, maxV);
    });

    maxSlider.addEventListener('input', (e) => {
      let val = parseInt(e.target.value, 10);
      const minV = parseInt(minSlider.value, 10);
      if (val <= minV) {
        val = minV + 1;
        e.target.value = val;
      }
      maxVal.textContent = val;
      this._updateStrokeFill();
      this._onStrokeChange(minV, val);
    });

    // Reset stroke button
    this._panel.querySelector('#btn-reset-stroke').addEventListener('click', () => this._onResetStroke());

    // Handy output-limits (cutoff) sliders — a hard floor/ceiling clamp,
    // separate from the stroke-range remap above. Persisted to
    // `handy.cutoff`; read at upload time by app.js `_cutoffFromSettings`,
    // so changes take effect on the next video load / variant switch (same
    // model as the Range Extender — HSSP bakes it into the uploaded script).
    this._initHandyCutoff();
    this._initHandyInvert();
    this._initHybridHoldFade();

    // Tab switching — click activates a tab; arrow keys move focus
    // within the tablist per WAI-ARIA APG (Left/Right + Home/End,
    // wrapping at edges).
    const tabButtons = Array.from(this._panel.querySelectorAll('.connection-panel__tab'));
    for (const tab of tabButtons) {
      tab.addEventListener('click', () => this._switchTab(tab.dataset.tab));
      tab.addEventListener('keydown', (e) => {
        const idx = tabButtons.indexOf(tab);
        let nextIdx = null;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabButtons.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = tabButtons.length - 1;
        if (nextIdx != null) {
          e.preventDefault();
          const next = tabButtons[nextIdx];
          this._switchTab(next.dataset.tab);
          next.focus();
        }
      });
    }

    // SDK callbacks
    this.handy.onConnect = () => {
      // Populate firmware/model here, not only in `_onConnect`. That handler
      // runs when the user clicks the button in this panel — so a connection
      // established ANY other way (auto-connect at launch, an SDK reconnect)
      // left the device info showing "—" even though the manager had it all
      // along. Dave, 2026-08-26: "its launched and connected no firmware
      // version is shown". Verified: `handy.deviceInfo.fwVersion` was
      // "4.2.1+ca4dd961" at that exact moment, and the panel read "—".
      //
      // Worth more than a cosmetic fix — Welliambrisk (#328) reports his
      // Handy misbehaving specifically in "any connection style where it is
      // now able to display my firmware version", so whether this field is
      // populated has been read as a signal about the connection itself.
      this._updateDeviceInfo();
      this._updateStatus('connected');
    };
    // Fires when firmware/model actually arrive, which is after onConnect.
    // Without this the panel only ever showed device info when the user
    // happened to click Connect in the panel itself.
    this.handy.onDeviceInfo = () => this._updateDeviceInfo();
    this.handy.onDisconnect = () => this._updateStatus('disconnected');
    this.handy.onError = (msg) => this._showError(msg);
    // Commands stopped landing / started landing again. Only fired on a
    // change, so this is safe to route straight at the status display.
    this.handy.onResponsivenessChange = (responsive) => {
      if (!this.handy.connected) return;   // a disconnect owns the status instead
      this._updateStatus(responsive ? this._healthyHandyStatus() : 'unresponsive');
      if (this._onHandyHealthChanged) this._onHandyHealthChanged(responsive);
    };
    // A command has been in flight longer than the slow threshold, or
    // everything has caught up. Distinct from responsiveness: nothing has
    // failed yet, but the device has gone quiet and the user is entitled to
    // know that BEFORE the app gives up on it. A hard failure outranks this —
    // "not responding" must not be downgraded to "responding slowly".
    this.handy.onSlownessChange = (slow) => {
      if (!this.handy.connected) return;
      if (!this.handy.responsive) return;
      this._updateStatus(slow ? 'slow' : 'connected');
    };

    // Buttplug callbacks + events
    if (this.buttplug) {
      this._panel.querySelector('#btn-bp-connect').addEventListener('click', () => this._onButtplugConnect());
      this._panel.querySelector('#btn-bp-scan').addEventListener('click', () => this._onButtplugScan());
      this._wireButtplugTuning();
      this._panel.querySelector('#btn-bp-resync').addEventListener('click', () => this._onButtplugResync());

      this.buttplug.onConnect = () => this._updateButtplugStatus('connected');
      this.buttplug.onDisconnect = () => this._updateButtplugStatus('disconnected');
      this.buttplug.onDeviceAdded = (dev) => this._updateButtplugDeviceList();
      this.buttplug.onDeviceRemoved = (dev) => this._updateButtplugDeviceList();
      this.buttplug.onError = (msg) => this._showButtplugError(msg);
    }

    // TCode callbacks + events
    if (this.tcodeManager) {
      this._panel.querySelector('#tcode-connect-btn').addEventListener('click', () => this._onTCodeConnect());
      // Go home (#384, #389): the app pauses the video, then every axis eases
      // to the middle (TCodeSync.goHome). The button rests while it moves.
      const homeBtn = this._panel.querySelector('#tcode-home-btn');
      homeBtn?.addEventListener('click', () => {
        if (!this._onTCodeGoHome || homeBtn.disabled) return;
        homeBtn.disabled = true;
        Promise.resolve()
          .then(() => this._onTCodeGoHome())
          .catch((err) => console.warn('[ConnectionPanel] T-Code Go home failed:', err?.message || err))
          .finally(() => setTimeout(() => { homeBtn.disabled = false; }, GO_HOME_MOVE_MS));
      });
      this._panel.querySelector('#tcode-refresh-btn').addEventListener('click', () => this._refreshTCodePorts());
      const transportSelect = this._panel.querySelector('#tcode-transport-select');
      if (transportSelect) {
        transportSelect.addEventListener('change', () => this._onTCodeTransportChange());
      }

      // Restore saved settings — both legacy (serial) and new transport-aware.
      const savedTransport = this.settings.get('tcode.transport') || 'serial';
      const savedPort = this.settings.get('tcode.port') || '';
      const savedBaud = this.settings.get('tcode.baudRate') || 115200;
      const savedUdpHost = this.settings.get('tcode.udpHost') || '';
      const savedUdpPort = this.settings.get('tcode.udpPort') || '';
      const savedWsUrl = this.settings.get('tcode.wsUrl') || '';
      const savedPrecision = Number(this.settings.get('tcode.precision')) || 3;

      if (transportSelect) transportSelect.value = savedTransport;
      this._panel.querySelector('#tcode-baud-select').value = String(savedBaud);
      const udpHost = this._panel.querySelector('#tcode-udp-host');
      const udpPort = this._panel.querySelector('#tcode-udp-port');
      const wsUrl = this._panel.querySelector('#tcode-ws-url');
      const precisionSelect = this._panel.querySelector('#tcode-precision-select');
      if (udpHost) udpHost.value = savedUdpHost;
      if (udpPort && savedUdpPort) udpPort.value = String(savedUdpPort);
      if (wsUrl) wsUrl.value = savedWsUrl;
      if (precisionSelect) {
        precisionSelect.value = String(savedPrecision);
        // Apply immediately so the manager emits the right precision even
        // before the user clicks Connect.
        this.tcodeManager.setPrecision?.(savedPrecision);
        precisionSelect.addEventListener('change', () => {
          const digits = parseInt(precisionSelect.value, 10);
          this.tcodeManager.setPrecision?.(digits);
          this.settings.set('tcode.precision', digits);
        });
      }
      // Output rate (advanced) — smoother wired motion at higher Hz. Applies
      // live to the sync engine (restarts its scheduler) and persists.
      const rateSelect = this._panel.querySelector('#tcode-update-rate-select');
      if (rateSelect) {
        // Fallback matches the store default (60 since the keyframe-output
        // rework) — a mismatched fallback here showed 25 in the dropdown
        // while the engine actually ran at 60.
        const savedRate = Number(this.settings.get('tcode.updateRateHz')) || 60;
        rateSelect.value = String(savedRate);
        this.tcodeSync?.setUpdateRate?.(savedRate);
        rateSelect.addEventListener('change', () => {
          const hz = parseInt(rateSelect.value, 10) || 25;
          this.tcodeSync?.setUpdateRate?.(hz);
          this.settings.set('tcode.updateRateHz', hz);
        });
      }
      this._onTCodeTransportChange();

      this.tcodeManager.onConnect = () => this._updateTCodeStatus('connected');
      this.tcodeManager.onDisconnect = () => this._updateTCodeStatus('disconnected');
      // A failed connect reports only here (FT-060). Kept for the connect
      // that is running, which shows it once it returns.
      this.tcodeManager.onError = (msg) => { this._connectFailure.tcode = msg; };

      // Push saved axis ranges/enabled state into tcodeSync so they apply
      // as soon as the device connects — no need to open the panel first.
      this._applyTCodeAxisSettings();

      // Initial port scan (only meaningful for serial transport, but cheap)
      this._refreshTCodePorts(savedPort);
    }

    // Settings tab — language dropdown (Phase 4 of the i18n rollout)

    // Autoblow callbacks + events
    if (this.autoblowManager) {
      this._panel.querySelector('#ab-connect-btn').addEventListener('click', () => this._onAutoblowConnect());

      const savedToken = this.settings.get('autoblow.token') || '';
      if (savedToken) this._panel.querySelector('#ab-token-input').value = savedToken;

      const savedOffset = this.settings.get('autoblow.offset') || 0;
      this._panel.querySelector('#ab-offset').value = String(savedOffset);
      this._panel.querySelector('#ab-offset-value').textContent = `${savedOffset}ms`;

      this._panel.querySelector('#ab-offset').addEventListener('input', (e) => {
        const v = parseInt(e.target.value, 10);
        this._panel.querySelector('#ab-offset-value').textContent = `${v}ms`;
      });
      this._panel.querySelector('#ab-offset').addEventListener('change', (e) => {
        const v = parseInt(e.target.value, 10);
        this.settings.set('autoblow.offset', v);
        if (this.autoblowManager?.connected) this.autoblowManager.syncOffset(v);
      });

      this._initAutoblowRange();
      this._initAutoblowCutoff();

      // A failed connect reports only here (FT-060). An upload that fails
      // later reports here too: only a connect in progress shows it, since
      // the tab of a connected device must keep saying "Connected".
      this.autoblowManager.onError = (msg) => {
        if (this._autoblowConnecting) this._connectFailure.autoblow = msg;
      };

      // Measure, then OFFER to apply. Deliberately not automatic: the offset
      // may have been tuned by hand and silently overwriting that is worse
      // than making the user press one more button.
      this._panel.querySelector('#ab-latency-btn')?.addEventListener('click', async () => {
        const btn = this._panel.querySelector('#ab-latency-btn');
        const display = this._panel.querySelector('#ab-latency');
        const applyBtn = this._panel.querySelector('#ab-latency-apply');
        const originalText = btn.textContent;
        btn.disabled = true;
        btn.textContent = t('connection.btn.measuring');
        try {
          // Several probes, not one. A single cloud round trip is noisy and
          // one unlucky sample written into the offset silently breaks sync.
          const samples = [];
          for (let i = 0; i < LATENCY_SAMPLE_COUNT; i++) {
            samples.push(await this.autoblowManager.estimateLatency());
          }
          const latency = medianLatency(samples);
          this._measuredLatencyMs = latency;

          if (isApplicableLatency(latency)) {
            display.textContent = `${latency}ms`;
            if (applyBtn) applyBtn.hidden = false;
            showToast(t('connection.autoblow.latencyToast', { ms: latency }), 'info', 2500);
          } else {
            // estimateLatency() returns 0 when disconnected AND on error, so
            // 0 means "no reading" — never write it over a good offset.
            display.textContent = '—';
            if (applyBtn) applyBtn.hidden = true;
            showToast(t('connection.autoblow.latencyNoReading'), 'warn', 3500);
          }
        } catch (err) {
          showToast(t('connection.autoblow.latencyFailed', { error: err?.message || 'unknown error' }), 'error', 4000);
        } finally {
          btn.textContent = originalText;
          btn.disabled = false;
        }
      });

      this._panel.querySelector('#ab-latency-apply')?.addEventListener('click', () => {
        const measured = this._measuredLatencyMs;
        if (!isApplicableLatency(measured)) return;
        const value = clampToOffsetRange(measured);
        this.settings.set('autoblow.offset', value);
        const slider = this._panel.querySelector('#ab-offset');
        const label = this._panel.querySelector('#ab-offset-value');
        if (slider) slider.value = String(value);
        if (label) label.textContent = `${value}ms`;
        if (this.autoblowManager?.connected) this.autoblowManager.syncOffset(value);
        showToast(t('connection.autoblow.latencyApplied', { ms: value }), 'success', 2500);
      });

      this.autoblowManager.onConnect = () => this._updateAutoblowStatus('connected');
      this.autoblowManager.onDisconnect = () => this._updateAutoblowStatus('disconnected');
    }

    // VR Bridge UI + offset slider live in components/vr-modal.js now —
    // this panel stays focused on physical devices (Handy / Buttplug /
    // TCode / Autoblow). The bridge itself still runs; only the UI moved.
  }

  /**
   * The eye beside a secret field (the Handy connection key, the Autoblow
   * token): it shows the value as text while it is pressed, and masks it
   * again on a second press or when the panel closes. Privacy, Handy session
   * 2026-11-17 (also in v0.9.2): the Handy key was a plain text field, so a
   * screenshot, a screen share or a stream of this tab showed it. Only the
   * field's type changes: its value, paste and Enter-to-connect are as they
   * were, and nothing here logs the value.
   */
  _bindSecretReveal(input, button) {
    if (!input || !button) return;
    this._secretFields = this._secretFields || [];
    this._secretFields.push({ input, button });
    this._showSecret(input, button, false);
    button.addEventListener('click', () => this._showSecret(input, button, input.type === 'password'));
  }

  _showSecret(input, button, shown) {
    input.type = shown ? 'text' : 'password';
    // A toggle button: aria-pressed carries the state and the accessible
    // name stays "Show ..." (bf-review BF-R4, 2026-11-19: a name that
    // flipped to "Hide ..." was read as "Hide key, toggle button, pressed",
    // the state twice and contradicting itself; the app's other toggles keep
    // one name too). The tooltip says what a press does. Both in the live
    // language (the data-i18n attributes are re-read on a language switch).
    button.setAttribute('aria-pressed', shown ? 'true' : 'false');
    const name = button.dataset.revealShow;
    const tip = shown ? button.dataset.revealHide : button.dataset.revealShow;
    if (name) {
      button.setAttribute('data-i18n-aria-label', name);
      button.setAttribute('aria-label', t(name));
    }
    if (tip) {
      button.setAttribute('data-i18n-title', tip);
      button.title = t(tip);
    }
    button.replaceChildren(icon(shown ? EyeOff : Eye, { width: 16, height: 16 }));
  }

  /** Mask every secret field again (the panel closed). */
  _maskSecrets() {
    for (const { input, button } of this._secretFields || []) {
      if (input.type !== 'password') this._showSecret(input, button, false);
    }
  }

  _loadSavedSettings() {
    const savedKey = this.settings.get('handy.connectionKey');
    if (savedKey) {
      this._panel.querySelector('#connection-key-input').value = savedKey;
    }

    const savedOffset = this.settings.get('handy.defaultOffset');
    if (savedOffset != null) {
      this._panel.querySelector('#offset-slider').value = savedOffset;
      this._panel.querySelector('#offset-number').value = savedOffset;
    }

    const savedMin = this.settings.get('handy.slideMin');
    const savedMax = this.settings.get('handy.slideMax');
    if (savedMin != null) {
      this._panel.querySelector('#stroke-min-slider').value = savedMin;
      this._panel.querySelector('#stroke-min-val').textContent = savedMin;
    }
    if (savedMax != null) {
      this._panel.querySelector('#stroke-max-slider').value = savedMax;
      this._panel.querySelector('#stroke-max-val').textContent = savedMax;
    }
    this._updateStrokeFill();

    // Load saved Buttplug port
    const savedPort = this.settings.get('buttplug.port');
    if (savedPort != null) {
      const portInput = this._panel.querySelector('#bp-port-input');
      if (portInput) portInput.value = savedPort;
    }
  }

  async _onConnect() {
    const keyInput = this._panel.querySelector('#connection-key-input');
    const key = keyInput.value.trim();

    if (!key || key.length < 5) {
      this._showError(t('error.connectionKeyTooShort'));
      return;
    }

    if (this.handy.connected) {
      await this.handy.disconnect();
      this._updateStatus('disconnected');
      return;
    }

    this._updateStatus('connecting');
    const success = await this.handy.connect(key);

    if (success) {
      // Save key
      this.settings.set('handy.connectionKey', key);

      // Update device info display
      this._updateDeviceInfo();

      // Run time sync
      await this._onResync();

      this._updateStatus('connected');
    } else {
      this._updateStatus('error');
    }
  }

  /**
   * Which "things are working" status to show — plain connected, or connected
   * with a command currently overdue. Recovering from a failure while a call
   * is still outstanding must not paint a clean "Connected" over it.
   */
  _healthyHandyStatus() {
    return this.handy?.slow ? 'slow' : 'connected';
  }

  /**
   * The status to re-draw a device tab with after a language switch: the
   * one it last showed, unless the live connection flag contradicts it (a
   * missed callback must not keep a dead device "Connected", or vice versa).
   * @param {string|null} last — what the tab last showed
   * @param {boolean} connected — the manager's live flag
   * @returns {string}
   */
  _replayStatus(last, connected) {
    if (connected) return ['connected', 'slow', 'unresponsive'].includes(last) ? last : 'connected';
    return ['connecting', 'error'].includes(last) ? last : 'disconnected';
  }

  /**
   * Tear the connection down and build it back up with the saved key.
   *
   * Deliberately a full disconnect-then-connect rather than a bare retry: the
   * states this exists to escape (device rejecting every command, cloud
   * session gone stale, mode cache pointing at a mode the device is no longer
   * in) are exactly the ones a fresh handshake clears and a retry does not.
   *
   * Only reachable while the status is unresponsive/error, so it cannot be
   * used to churn a healthy connection.
   */
  async _onReconnect() {
    const key = this._panel.querySelector('#connection-key-input')?.value?.trim()
      || this.settings.get('handy.connectionKey');
    if (!key) {
      this._showError(t('error.handyConnectionFailed'));
      return;
    }
    const reconnectBtn = this._panel.querySelector('#btn-reconnect');
    if (reconnectBtn) reconnectBtn.disabled = true;
    this._updateStatus('connecting');
    try {
      // Best-effort teardown — a device that is already gone will throw here
      // and that is not a reason to skip the reconnect.
      try { await this.handy.disconnect(); } catch { /* already gone */ }
      const ok = await this.handy.connect(key);
      if (ok) {
        this._updateDeviceInfo();
        this._updateStatus('connected');
      } else {
        this._updateStatus('error');
      }
    } finally {
      // Re-enable regardless. Leaving a disabled retry button behind is the
      // exact bug this panel just had.
      if (reconnectBtn) reconnectBtn.disabled = false;
    }
  }

  async _onResync() {
    const syncQuality = this._panel.querySelector('#sync-quality');
    syncQuality.textContent = t('connection.handy.syncing');

    const result = await this.handy.syncTime();
    if (result) {
      syncQuality.textContent = t('connection.handy.rtdResult', { rtd: Math.round(result.avgRtd) });
      // Re-engage HSSP playback at the current video position. The SDK's
      // `.sync()` routine leaves the device in a state where the next
      // hsspStop / setScript can be ignored; the app then thinks
      // playback is being controlled but pause / next-video commands
      // never reach the device. Mirrors the auto-drift recovery in
      // sync-engine.js — same fix shape, manual trigger.
      if (this.onResyncComplete) {
        try {
          await this.onResyncComplete();
        } catch (err) {
          console.warn('[ConnectionPanel] onResyncComplete failed:', err?.message || err);
        }
      }
    } else {
      syncQuality.textContent = t('connection.handy.syncFailed');
    }
  }

  /**
   * Buttplug "Reload script" — re-arm the sync engine at the current
   * video position. For the post-dropout state where the device is
   * connected and the script shows "ready" but nothing moves. App does
   * the actual re-arm; we just relay the outcome to the user.
   */
  _onButtplugResync() {
    const status = this._panel.querySelector('#bp-resync-status');
    const ok = this.onButtplugResync ? this.onButtplugResync() : false;
    if (status) {
      status.textContent = ok
        ? t('connection.buttplug.reloadDone')
        : t('connection.buttplug.reloadFailed');
      clearTimeout(this._bpResyncMsgTimer);
      this._bpResyncMsgTimer = setTimeout(() => { status.textContent = ''; }, 4000);
    }
  }

  _updateStatus(status) {
    this._lastStatus.handy = status;
    const led = this._panel.querySelector('#connection-led');
    const text = this._panel.querySelector('#connection-status-text');
    const btn = this._panel.querySelector('#btn-connect');
    const reconnectBtn = this._panel.querySelector('#btn-reconnect');
    // Offer the retry exactly when the connection is not healthy. Hidden the
    // rest of the time so the panel does not carry a permanently useless
    // button; `_updateStatus` is the single place status is decided, so this
    // cannot drift out of step with the LED.
    if (reconnectBtn) {
      reconnectBtn.hidden = !(status === 'unresponsive' || status === 'error');
    }
    const infoSection = this._panel.querySelector('#device-info-section');
    const syncSection = this._panel.querySelector('#sync-section');
    const offsetSection = this._panel.querySelector('#offset-section');
    const strokeSection = this._panel.querySelector('#stroke-section');

    this._setTabLedState('handy', status);
    led.className = 'connection-panel__led';

    switch (status) {
      case 'connected':
        led.classList.add('connection-panel__led--connected');
        text.textContent = t('connection.status.connected');
        btn.textContent = t('connection.btn.disconnect');
        // Re-enable. `connecting` disables this button and nothing here put it
        // back, so a MANUAL connect (the only path that passes through
        // `connecting`) left the button reading "Disconnect" and permanently
        // greyed out — no way to disconnect, and no way to retry a connection
        // that had gone bad. Auto-connect at launch skips `connecting`, which
        // is why it only ever bit people who paired by hand (Dave,
        // 2026-08-26; reproduced on-device). Every other branch in this switch
        // sets `disabled`, and so does the whole Buttplug/Autoblow equivalent
        // below — this one case was the omission.
        btn.disabled = false;
        infoSection.hidden = false;
        syncSection.hidden = false;
        offsetSection.hidden = false;
        strokeSection.hidden = false;
        this._handyEverConnected = true;
        // Apply saved offset and stroke zone to device
        this._applySavedDeviceSettings();
        break;

      // Session is up and commands are still expected to land, but one has
      // been outstanding longer than the slow threshold. Deliberately NOT an
      // error colour and no Reconnect button: nothing has failed, and telling
      // someone to reconnect a working device on a slow link would make things
      // worse. Welliambrisk watched a 20s stall behind a "Connected" label
      // with no indication anything was wrong (log, 2026-08-27).
      case 'slow':
        led.classList.add('connection-panel__led--connecting');
        text.textContent = t('connection.status.respondingSlowly');
        btn.textContent = t('connection.btn.disconnect');
        btn.disabled = false;
        infoSection.hidden = false;
        syncSection.hidden = false;
        offsetSection.hidden = false;
        strokeSection.hidden = false;
        break;

      // Session is up, but commands are not landing. Keeps the device
      // sections visible — settings still apply once it recovers — and keeps
      // Disconnect available, while the Reconnect button above appears.
      case 'unresponsive':
        led.classList.add('connection-panel__led--error');
        text.textContent = t('connection.status.notResponding');
        btn.textContent = t('connection.btn.disconnect');
        btn.disabled = false;
        infoSection.hidden = false;
        syncSection.hidden = false;
        offsetSection.hidden = false;
        strokeSection.hidden = false;
        break;

      case 'connecting':
        led.classList.add('connection-panel__led--connecting');
        text.textContent = t('connection.status.connecting');
        btn.textContent = t('connection.status.connecting');
        btn.disabled = true;
        break;

      case 'error':
        led.classList.add('connection-panel__led--error');
        text.textContent = t('connection.status.failed');
        btn.textContent = t('connection.btn.connect');
        btn.disabled = false;
        break;

      case 'disconnected':
      default:
        // "Disconnected" only when the device was previously connected
        // in this session (real drop-out). On first launch / after error
        // we say "Not connected" — neutral, not failure framing.
        text.textContent = this._handyEverConnected ? t('connection.status.disconnected') : t('connection.status.notConnected');
        btn.textContent = t('connection.btn.connect');
        btn.disabled = false;
        infoSection.hidden = true;
        syncSection.hidden = true;
        offsetSection.hidden = true;
        strokeSection.hidden = true;
        break;
    }
  }

  _updateDeviceInfo() {
    const info = this.handy.deviceInfo;
    if (!info) {
      // None (yet): show none, not the previous connection's firmware. After
      // a reconnect the old value stood there while the manager had no
      // firmware and HDSP moves were off (FT-117); a re-read that lands
      // fills it through onDeviceInfo. The model and the firmware warning
      // too: both were the previous connection's (block F review).
      this._panel.querySelector('#device-firmware').textContent = '—';
      this._panel.querySelector('#device-model').textContent = '—';
      const staleWarning = this._panel.querySelector('#firmware-warning');
      if (staleWarning) staleWarning.hidden = true;
      return;
    }

    this._panel.querySelector('#device-firmware').textContent = info.fwVersion || '—';
    this._panel.querySelector('#device-model').textContent = info.model || '—';

    // Check firmware status
    const fwWarning = this._panel.querySelector('#firmware-warning');
    if (info.fwStatus && info.fwStatus !== 0) {
      fwWarning.hidden = false;
    } else {
      fwWarning.hidden = true;
    }
  }

  _showError(message) {
    console.error('[ConnectionPanel]', message);
    const text = this._panel.querySelector('#connection-status-text');
    text.textContent = message;
  }

  async _onOffsetChange(value) {
    this.settings.set('handy.defaultOffset', value);
    if (this.handy.connected) {
      await this.handy.setOffset(value);
    }
  }

  async _onStrokeChange(min, max) {
    this.settings.set('handy.slideMin', min);
    this.settings.set('handy.slideMax', max);
    if (this.handy.connected) {
      await this.handy.setStrokeZone(min, max);
    }
  }

  async _onResetStroke() {
    this._panel.querySelector('#stroke-min-slider').value = 0;
    this._panel.querySelector('#stroke-max-slider').value = 100;
    this._panel.querySelector('#stroke-min-val').textContent = '0';
    this._panel.querySelector('#stroke-max-val').textContent = '100';
    this._updateStrokeFill();
    await this._onStrokeChange(0, 100);
  }

  _updateStrokeFill() {
    const min = parseInt(this._panel.querySelector('#stroke-min-slider').value, 10);
    const max = parseInt(this._panel.querySelector('#stroke-max-slider').value, 10);
    const fill = this._panel.querySelector('#stroke-fill');
    if (fill) {
      fill.style.left = `${min}%`;
      fill.style.width = `${max - min}%`;
    }
  }

  /**
   * Wire the Handy output-limits (cutoff) sliders. Loads the saved
   * `handy.cutoff` and commits changes back to settings with a min<max
   * guard. Unlike the stroke-range remap (live via setStrokeZone), the
   * cutoff is baked into the uploaded HSSP script, so it applies on the
   * next video load / variant switch — matching the Range Extender model.
   */
  _initHandyCutoff() {
    const minS = this._panel.querySelector('#handy-cutoff-min-slider');
    const maxS = this._panel.querySelector('#handy-cutoff-max-slider');
    const readout = this._panel.querySelector('#handy-cutoff-val');
    if (!minS || !maxS || !readout) return;

    const saved = this.settings.get('handy.cutoff');
    const sMin = (saved && Number.isFinite(saved.min)) ? saved.min : 0;
    const sMax = (saved && Number.isFinite(saved.max)) ? saved.max : 100;
    minS.value = String(sMin);
    maxS.value = String(sMax);
    readout.textContent = `${sMin}-${sMax}%`;

    const commit = () => {
      let mn = parseInt(minS.value, 10);
      let mx = parseInt(maxS.value, 10);
      if (mn >= mx) {  // prevent collapsed window
        if (document.activeElement === minS) { mn = mx - 1; minS.value = String(mn); }
        else { mx = mn + 1; maxS.value = String(mx); }
      }
      readout.textContent = `${mn}-${mx}%`;
      // Persist only if non-default, so an absent key reliably means "no clamp".
      if (mn === 0 && mx === 100) this.settings.set('handy.cutoff', null);
      else this.settings.set('handy.cutoff', { min: mn, max: mx });
      // Update the per-tick HDSP engine live (HSSP picks it up on next upload).
      if (this.onHandyCutoffChanged) this.onHandyCutoffChanged();
    };
    minS.addEventListener('input', commit);
    maxS.addEventListener('input', commit);
  }

  /**
   * Wire the Handy invert checkbox. Loads `handy.inverted` (strictly true =
   * on, so a missing key is off) and commits changes back, then tells the
   * app so it can flip HDSP live and re-arm HSSP when it is safe.
   */
  /** "Hybrid fades to off during holds" (EroScripts #434): player.hybridHoldFade, live on the engine. */
  _initHybridHoldFade() {
    const cb = this._panel.querySelector('#bp-hybrid-hold-fade');
    if (!cb) return;
    cb.checked = this.settings?.get?.('player.hybridHoldFade') === true;
    cb.addEventListener('change', () => {
      this.settings?.set?.('player.hybridHoldFade', cb.checked);
      this.buttplugSync?.setHybridHoldFade?.(cb.checked);
    });
  }

  _initHandyInvert() {
    const cb = this._panel.querySelector('#handy-invert-toggle');
    if (!cb) return;
    cb.checked = this.settings.get('handy.inverted') === true;
    cb.addEventListener('change', () => {
      this.settings.set('handy.inverted', cb.checked);
      if (this.onHandyInvertChanged) {
        Promise.resolve(this.onHandyInvertChanged()).catch((err) => {
          console.warn('[ConnectionPanel] Handy invert change failed:', err?.message || err);
        });
      }
    });
  }

  /**
   * Wire the Autoblow stroke-range sliders (#514 / #516). Persists to
   * `autoblow.range` ({min,max}, or null at 0-100 so an absent key means "no
   * rescale"); read at upload time by app.js `_autoblowRangeFromSettings`,
   * so it applies on the next video load, like the output limits below.
   */
  _initAutoblowRange() {
    const minS = this._panel.querySelector('#ab-range-min-slider');
    const maxS = this._panel.querySelector('#ab-range-max-slider');
    const readout = this._panel.querySelector('#ab-range-val');
    if (!minS || !maxS || !readout) return;

    const saved = this.settings.get('autoblow.range');
    const ok = saved && Number.isFinite(saved.min) && Number.isFinite(saved.max) && saved.min < saved.max;
    const sMin = ok ? saved.min : 0;
    const sMax = ok ? saved.max : 100;
    minS.value = String(sMin);
    maxS.value = String(sMax);
    readout.textContent = `${sMin}-${sMax}%`;

    const commit = () => {
      let mn = parseInt(minS.value, 10);
      let mx = parseInt(maxS.value, 10);
      if (mn >= mx) {  // prevent a collapsed window
        if (document.activeElement === minS) { mn = mx - 1; minS.value = String(mn); }
        else { mx = mn + 1; maxS.value = String(mx); }
      }
      readout.textContent = `${mn}-${mx}%`;
      if (mn === 0 && mx === 100) this.settings.set('autoblow.range', null);
      else this.settings.set('autoblow.range', { min: mn, max: mx });
    };
    minS.addEventListener('input', commit);
    maxS.addEventListener('input', commit);
  }

  /**
   * Wire the Autoblow output-limits (cutoff) sliders. Persists to
   * `autoblow.cutoff`; read at upload time by app.js `_cutoffFromSettings`,
   * so it applies on the next video load / variant switch (Autoblow is a
   * cloud device — the clamp is baked into the uploaded script).
   */
  _initAutoblowCutoff() {
    const minS = this._panel.querySelector('#ab-cutoff-min-slider');
    const maxS = this._panel.querySelector('#ab-cutoff-max-slider');
    const readout = this._panel.querySelector('#ab-cutoff-val');
    if (!minS || !maxS || !readout) return;

    const saved = this.settings.get('autoblow.cutoff');
    const sMin = (saved && Number.isFinite(saved.min)) ? saved.min : 0;
    const sMax = (saved && Number.isFinite(saved.max)) ? saved.max : 100;
    minS.value = String(sMin);
    maxS.value = String(sMax);
    readout.textContent = `${sMin}-${sMax}%`;

    const commit = () => {
      let mn = parseInt(minS.value, 10);
      let mx = parseInt(maxS.value, 10);
      if (mn >= mx) {
        if (document.activeElement === minS) { mn = mx - 1; minS.value = String(mn); }
        else { mx = mn + 1; maxS.value = String(mx); }
      }
      readout.textContent = `${mn}-${mx}%`;
      if (mn === 0 && mx === 100) this.settings.set('autoblow.cutoff', null);
      else this.settings.set('autoblow.cutoff', { min: mn, max: mx });
    };
    minS.addEventListener('input', commit);
    maxS.addEventListener('input', commit);
  }

  async _applySavedDeviceSettings() {
    const offset = this.settings.get('handy.defaultOffset') || 0;
    const min = this.settings.get('handy.slideMin') ?? 0;
    const max = this.settings.get('handy.slideMax') ?? 100;

    try {
      await this.handy.setOffset(offset);
      await this.handy.setStrokeZone(min, max);
    } catch (err) {
      console.warn('[ConnectionPanel] Failed to apply saved device settings:', err.message);
    }
  }

  /**
   * Mirror per-tab connection state onto the tab button's LED dot and
   * aria-label. Lets the user see "Handy is connected, Buttplug is not"
   * across the whole tab strip without clicking through. The LED is
   * visual; the aria-label is the canonical semantic value for screen
   * readers (Norman signifier — text canonical, colour secondary).
   * @param {string} tabId — 'handy' | 'buttplug' | 'tcode' | 'autoblow'
   * @param {string} status — 'connected' | 'connecting' | 'error' | 'disconnected'
   */
  _setTabLedState(tabId, status) {
    if (!this._panel) return;
    const led = this._panel.querySelector(`[data-tab-led="${tabId}"]`);
    if (led) {
      led.className = 'connection-panel__tab-led';
      // `unresponsive` and `slow` are Handy-only statuses and neither was
      // listed here, so the tab LED went BLANK for both — the strip claimed
      // nothing at all about a device that was in trouble, which is worse
      // than the "Connected" it replaced.
      if (status === 'connected') led.classList.add('connection-panel__tab-led--connected');
      else if (status === 'connecting' || status === 'slow') led.classList.add('connection-panel__tab-led--connecting');
      else if (status === 'error' || status === 'unresponsive') led.classList.add('connection-panel__tab-led--error');
    }
    const labels = {
      handy: 'Handy', buttplug: 'Buttplug.io',
      tcode: 'TCode', autoblow: 'Autoblow', estim: t('connection.estim.tab'),
    };
    const stateMap = {
      connected: t('connection.status.connected'),
      connecting: t('connection.status.connecting'),
      slow: t('connection.status.respondingSlowly'),
      unresponsive: t('connection.status.notResponding'),
      error: t('connection.status.failed'),
      disconnected: t('connection.status.notConnected'),
    };
    const tabBtn = this._panel.querySelector(`#connection-panel__tab-btn-${tabId}`);
    if (tabBtn) {
      tabBtn.setAttribute('aria-label', `${labels[tabId] || tabId}: ${stateMap[status] || status}`);
    }
  }

  // --- Tab Switching ---

  _switchTab(tabId) {
    this._activeTab = tabId;

    // Update tab buttons: visual --active class + ARIA aria-selected +
    // roving tabindex (only the active tab is reachable via Tab; arrow
    // keys move within the tablist per WAI-ARIA APG).
    for (const tab of this._panel.querySelectorAll('.connection-panel__tab')) {
      const isActive = tab.dataset.tab === tabId;
      tab.classList.toggle('connection-panel__tab--active', isActive);
      tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
      tab.tabIndex = isActive ? 0 : -1;
    }

    this._panel.querySelector('#tab-handy').hidden = tabId !== 'handy';
    this._panel.querySelector('#tab-buttplug').hidden = tabId !== 'buttplug';
    this._panel.querySelector('#tab-tcode').hidden = tabId !== 'tcode';
    this._panel.querySelector('#tab-autoblow').hidden = tabId !== 'autoblow';
    const audienceTab = this._panel.querySelector('#tab-audience');
    if (audienceTab) audienceTab.hidden = tabId !== 'audience';
    const estimTab = this._panel.querySelector('#tab-estim');
    if (estimTab) estimTab.hidden = tabId !== 'estim';
    this._panel.querySelector('#tab-sync').hidden = tabId !== 'sync';
    if (tabId === 'sync') this._refreshSyncTab();
    if (tabId === 'audience') this._ensureAudiencePanelMounted();
    if (tabId === 'estim') this._ensureEstimPanelMounted();
  }

  /** Mount the E-stim tab once; later shows list the outputs again (one may have been plugged in). */
  _ensureEstimPanelMounted() {
    if (this._estimPanel) { this._estimPanel.refreshOutputs(); return; }
    const mountSlot = this._panel.querySelector('#estim-panel-mount');
    if (!mountSlot || !this.estimAudio) return;
    Promise.all([import('./estim-audio-panel.js'), import('./modal.js')]).then(([{ EstimAudioPanel }, { Modal }]) => {
      if (this._estimPanel) return;
      this._estimPanel = new EstimAudioPanel({
        element: mountSlot,
        engine: this.estimAudio,
        settings: this.settings,
        getNow: () => this.getEstimNow?.() || { hasVideo: false, file: null },
        confirm: (title, body, opts) => Modal.confirm(title, body, opts),
      });
    }).catch((err) => console.warn('[Estim] the E-stim tab could not load:', err?.message || err));
  }

  /**
   * Lazy-mount the AudiencePanel + sync the Audience tab LED to the
   * bridge's aggregate status. Idempotent.
   */
  _ensureAudiencePanelMounted() {
    if (this._audiencePanel) return;
    const mountSlot = this._panel.querySelector('#audience-panel-mount');
    if (!mountSlot) return;
    if (!this.audienceBridge) return;  // bridge not wired yet — no-op
    import('./audience-panel.js').then(({ AudiencePanel }) => {
      this._audiencePanel = new AudiencePanel({
        element: mountSlot,
        bridge: this.audienceBridge,
        onOpenPopout: () => window.funsync.audiencePopoutOpen?.(),
        onClosePopout: () => window.funsync.audiencePopoutClose?.(),
        isPopoutOpen: async () => {
          const s = await window.funsync.audiencePopoutStatus?.();
          return !!s?.open;
        },
      });
    });
  }

  /**
   * Refresh the Audience tab LED. Called from the constructor wiring
   * by app.js when the bridge's aggregate state changes.
   */
  setAudienceTabLed(state) {
    this._setTabLedState('audience', this._mapAudienceAggregateToLed(state));
  }

  _mapAudienceAggregateToLed(state) {
    switch (state) {
      case 'connected': return 'connected';
      case 'warning':   return 'connecting';
      case 'error':     return 'error';
      default:          return 'disconnected';
    }
  }

  // --- Buttplug ---

  async _onButtplugConnect() {
    if (!this.buttplug) return;

    if (this.buttplug.connected) {
      await this.buttplug.disconnect();
      this._updateButtplugStatus('disconnected');
      return;
    }

    const port = parseInt(this._panel.querySelector('#bp-port-input').value, 10) || 12345;
    this.settings.set('buttplug.port', port);

    this._updateButtplugStatus('connecting');
    const success = await this.buttplug.connect(port);

    if (success) {
      this._updateButtplugStatus('connected');
      // Auto-scan after connect
      await this.buttplug.startScanning();
    } else {
      this._updateButtplugStatus('error');
    }
  }

  /**
   * Buttplug output tuning — linear strategy, lookahead, min stroke.
   *
   * Moved here from Settings ▸ Playback (2026-08-05). Unlike there, this
   * panel already holds `buttplugSync`, so it drives it directly instead of
   * routing three callbacks back out through app.js.
   *
   * Lookahead and min-stroke only apply to action-boundary mode. They're
   * dimmed rather than hidden when interpolated is selected, so the options
   * stay discoverable (Nielsen #1) — the same treatment they had before.
   */
  _wireButtplugTuning() {
    const strategy = this._panel.querySelector('#bp-linear-strategy');
    const lookahead = this._panel.querySelector('#bp-lookahead');
    const lookaheadVal = this._panel.querySelector('#bp-lookahead-val');
    const lookaheadRow = this._panel.querySelector('#bp-lookahead-row');
    const minStroke = this._panel.querySelector('#bp-min-stroke');
    const minStrokeVal = this._panel.querySelector('#bp-min-stroke-val');
    const minStrokeRow = this._panel.querySelector('#bp-min-stroke-row');

    const applyStrategyVisibility = (value) => {
      const isActionBoundary = value === 'action-boundary';
      for (const [row, range] of [[lookaheadRow, lookahead], [minStrokeRow, minStroke]]) {
        if (!row) continue;
        row.classList.toggle('connection-panel__field--inert', !isActionBoundary);
        if (range) {
          range.disabled = !isActionBoundary;
          range.setAttribute('aria-disabled', String(!isActionBoundary));
        }
      }
    };

    if (strategy) {
      const saved = this.settings?.get?.('player.linearStrategy') || 'action-boundary';
      strategy.value = saved;
      applyStrategyVisibility(saved);
      strategy.addEventListener('change', () => {
        const val = strategy.value;
        this.settings?.set?.('player.linearStrategy', val);
        applyStrategyVisibility(val);
        this.buttplugSync?.setLinearStrategy?.(val);
      });
    }

    const wireRange = (input, valueEl, key, fallback, apply) => {
      if (!input) return;
      const saved = this.settings?.get?.(key);
      const initial = saved != null ? saved : fallback;
      input.value = initial;
      if (valueEl) valueEl.textContent = `${initial}ms`;
      input.addEventListener('input', () => {
        const val = parseInt(input.value, 10) || 0;
        if (valueEl) valueEl.textContent = `${val}ms`;
        this.settings?.set?.(key, val);
        apply(val);
      });
    };

    this._panel.querySelector('#bp-sync-test-btn')?.addEventListener('click', async () => {
      const { openBtSyncTestDialog } = await import('./bt-sync-test-dialog.js');
      const res = await openBtSyncTestDialog({
        manager: this.buttplug,
        settings: this.settings,
        sync: this.buttplugSync,
        pausePlayback: () => { try { window.app?.videoPlayer?.video?.pause?.(); } catch { /* no player */ } },
      });
      if (res?.saved) {
        showToast(t('connection.syncTest.saved', { ms: res.offsetMs }), 'success', 3000);
        this._refreshSyncTab?.();
      }
    });
    wireRange(lookahead, lookaheadVal, 'player.linearLookaheadMs', 60,
      (v) => this.buttplugSync?.setLinearLookaheadMs?.(v));
    wireRange(minStroke, minStrokeVal, 'player.minStrokeMs', 60,
      (v) => this.buttplugSync?.setMinStrokeMs?.(v));
  }

  async _onButtplugScan() {
    if (!this.buttplug?.connected) return;
    await this.buttplug.startScanning();
  }

  _updateButtplugStatus(status) {
    this._lastStatus.buttplug = status;
    const led = this._panel.querySelector('#bp-connection-led');
    const text = this._panel.querySelector('#bp-connection-status-text');
    const btn = this._panel.querySelector('#btn-bp-connect');
    const deviceSection = this._panel.querySelector('#bp-device-section');

    this._setTabLedState('buttplug', status);
    led.className = 'connection-panel__led';

    switch (status) {
      case 'connected':
        led.classList.add('connection-panel__led--connected');
        text.textContent = t('connection.status.connectedToIntiface');
        btn.textContent = t('connection.btn.disconnect');
        btn.disabled = false;
        deviceSection.hidden = false;
        this._buttplugEverConnected = true;
        this._updateButtplugDeviceList();
        break;

      case 'connecting':
        led.classList.add('connection-panel__led--connecting');
        text.textContent = t('connection.status.connecting');
        btn.textContent = t('connection.status.connecting');
        btn.disabled = true;
        break;

      case 'error':
        led.classList.add('connection-panel__led--error');
        text.textContent = t('connection.status.failedIntiface');
        btn.textContent = t('connection.btn.connect');
        btn.disabled = false;
        break;

      case 'disconnected':
      default:
        text.textContent = this._buttplugEverConnected ? t('connection.status.disconnected') : t('connection.status.notConnected');
        btn.textContent = t('connection.btn.connect');
        btn.disabled = false;
        deviceSection.hidden = true;
        break;
    }
  }

  _updateButtplugDeviceList() {
    if (!this.buttplug) return;

    const list = this._panel.querySelector('#bp-device-list');
    const devices = this.buttplug.devices;

    if (devices.length === 0) {
      list.innerHTML = `<div class="connection-panel__no-devices" data-i18n="connection.buttplug.noDevices">${_esc(t('connection.buttplug.noDevices'))}</div>`;
      return;
    }

    list.innerHTML = '';
    for (const dev of devices) {
      const row = document.createElement('div');
      row.className = 'connection-panel__device-row';

      // Header: name + badges + test button
      const header = document.createElement('div');
      header.className = 'connection-panel__device-header';

      const nameEl = document.createElement('span');
      nameEl.className = 'connection-panel__device-name';
      nameEl.textContent = dev.name;
      header.appendChild(nameEl);

      const badges = document.createElement('span');
      badges.className = 'connection-panel__device-badges';
      if (dev.canLinear) badges.appendChild(this._makeBadge(t('connection.buttplug.badgeLinear'), 'linear'));
      if (dev.canVibrate) badges.appendChild(this._makeBadge(t('connection.buttplug.badgeVibrate'), 'vibrate'));
      if (dev.canRotate) badges.appendChild(this._makeBadge(t('connection.buttplug.badgeRotate'), 'rotate'));
      if (dev.canScalar) badges.appendChild(this._makeBadge(t('connection.buttplug.badgeEstim'), 'estim'));
      if (dev.canOscillate) badges.appendChild(this._makeBadge(t('connection.buttplug.badgeMachine'), 'machine'));
      if (dev.canHeat) badges.appendChild(this._makeBadge(t('connection.buttplug.badgeHeat'), 'heat'));
      if (dev.canSpray) badges.appendChild(this._makeBadge(t('connection.buttplug.badgeSpray'), 'spray'));
      header.appendChild(badges);

      const testBtn = document.createElement('button');
      testBtn.className = 'connection-panel__action connection-panel__action--utility connection-panel__device-test';
      testBtn.textContent = t('connection.btn.test');
      testBtn.title = t('connection.buttplug.testTitle');
      testBtn.addEventListener('click', () => this._testDevice(dev));
      header.appendChild(testBtn);

      row.appendChild(header);

      // Axis assignment
      const axisRow = document.createElement('div');
      axisRow.className = 'connection-panel__device-axis-row';
      const axisLabel = document.createElement('span');
      axisLabel.className = 'connection-panel__device-axis-label';
      axisLabel.textContent = t('connection.buttplug.source');
      const axisSelect = document.createElement('select');
      axisSelect.className = 'connection-panel__device-select';
      // Found by this, not by its class: the mode selects share it (E-03).
      axisSelect.dataset.control = 'source';
      axisSelect.title = t('connection.buttplug.sourceTitle');

      // Per-device axis assignment dropdown. Labels follow "Name (Code)"
      // so the user can recognise both the friendly name AND the TCode
      // identifier they see elsewhere (TCode panel, library cards).
      // Previously L0 was labelled "Main Script" without the code,
      // breaking that recognition pattern.
      // TCode axis names (Surge/Sway/Twist/Roll/Pitch/Vibe/Lube/Pump/Suction/Valve)
      // are standard kinematics terminology in the funscript community across
      // every language — kept as English so users recognise the codes they see
      // in scripts/forums. Only the leading "Main / Stroke" portion of L0 is
      // translated since that's an app-specific framing.
      const axisOptions = [
        { value: 'L0', label: t('connection.buttplug.axisMainStroke') },
        { value: '__custom__', label: t('connection.buttplug.axisCustom') },
        { value: 'L1', label: 'Surge (L1)' },
        { value: 'L2', label: 'Sway (L2)' },
        { value: 'R0', label: 'Twist (R0)' },
        { value: 'R1', label: 'Roll (R1)' },
        { value: 'R2', label: 'Pitch (R2)' },
        { value: 'V0', label: 'Vibe (V0)' },
        // The channels multi-axis.js AXIS_DEFINITIONS gives these axes, as the
        // player feeds them (block C fix-up 2026-11-06): pump alone on V1,
        // suck on A1 and lube on A2. "Lube/Pump (V1)" and "Suction (V2)" were
        // the old table; nothing plays on V2 now (a saved V2 loads as A1).
        { value: 'V1', label: 'Pump (V1)' },
        { value: 'A0', label: 'Valve (A0)' },
        { value: 'A1', label: 'Suck (A1)' },
        { value: 'A2', label: 'Lube (A2)' },
      ];
      for (const opt of axisOptions) {
        const o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        axisSelect.appendChild(o);
      }

      // Determine current value
      axisSelect.value = this._buttplugSourceValue(dev);

      axisSelect.addEventListener('change', () => {
        if (!this.buttplugSync) return;
        const val = axisSelect.value;
        if (val === '__custom__') {
          // Don't change assignment — custom routing manages it per-video
          // Just clear any manual override so custom routing takes effect
          this.buttplugSync.setAxisAssignment(dev.index, null);
        } else {
          this.buttplugSync.setAxisAssignment(dev.index, val);
        }
        this._saveButtplugDeviceSettings();
      });

      // Single controls row: source + mode + invert
      const controlsRow = document.createElement('div');
      controlsRow.className = 'connection-panel__device-controls-row';

      axisRow.appendChild(axisLabel);
      axisRow.appendChild(axisSelect);
      controlsRow.appendChild(axisRow);

      if (dev.canVibrate) {
        controlsRow.appendChild(this._makeModeSelect(dev, 'vibe', t('connection.buttplug.vibrationModeTitle'), 'speed',
          () => this.buttplugSync?.getVibeMode(dev.index) || 'speed',
          (val) => { if (this.buttplugSync) this.buttplugSync.setVibeMode(dev.index, val); }
        ));
      }
      if (dev.canRotate) {
        controlsRow.appendChild(this._makeModeSelect(dev, 'rotate', t('connection.buttplug.rotationModeTitle'), 'speed',
          () => this.buttplugSync?.getRotateMode(dev.index) || 'speed',
          (val) => { if (this.buttplugSync) this.buttplugSync.setRotateMode(dev.index, val); }
        ));
      }
      if (dev.canOscillate) {
        controlsRow.appendChild(this._makeModeSelect(dev, 'oscillate', t('connection.buttplug.machineModeTitle'), 'speed',
          () => this.buttplugSync?.getOscillateMode(dev.index) || 'speed',
          (val) => { if (this.buttplugSync) this.buttplugSync.setOscillateMode(dev.index, val); }
        ));
      }
      if (dev.canScalar) {
        controlsRow.appendChild(this._makeModeSelect(dev, 'scalar', t('connection.buttplug.estimModeTitle'), 'position',
          () => this.buttplugSync?.getScalarMode(dev.index) || 'position',
          (val) => { if (this.buttplugSync) this.buttplugSync.setScalarMode(dev.index, val); }
        ));
      }

      // Invert toggle
      const invertLabel = document.createElement('label');
      invertLabel.className = 'connection-panel__device-toggle connection-panel__vib-control';
      const invertCheck = document.createElement('input');
      invertCheck.type = 'checkbox';
      invertCheck.checked = this.buttplugSync?.isInverted(dev.index) || false;
      invertCheck.addEventListener('change', () => {
        if (this.buttplugSync) {
          this.buttplugSync.setInverted(dev.index, invertCheck.checked);
          this._saveButtplugDeviceSettings();
        }
      });
      invertLabel.appendChild(invertCheck);
      invertLabel.appendChild(document.createTextNode(' ' + t('connection.buttplug.invert')));
      controlsRow.appendChild(invertLabel);

      // Info button
      if (dev.canVibrate || dev.canScalar || dev.canRotate || dev.canOscillate) {
        const infoBtn = document.createElement('button');
        infoBtn.className = 'connection-panel__device-info-btn';
        infoBtn.title = t('connection.buttplug.modeHelp');
        infoBtn.appendChild(icon(Info, { width: 14, height: 14 }));
        infoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this._showVibeModeHelp(infoBtn);
        });
        controlsRow.appendChild(infoBtn);
      }

      row.appendChild(controlsRow);

      // Per-device range — applies to every command type this device
      // supports (linear, vibrate, scalar, rotate). Mirrors the TCode
      // per-axis range pattern so users learn one control surface. The
      // dual slider's clamp logic prevents min >= max which would
      // collapse the range and freeze the device.
      const rangeRow = document.createElement('div');
      rangeRow.className = 'connection-panel__device-safety';
      const rangeMinLabel = document.createElement('span');
      rangeMinLabel.className = 'connection-panel__tcode-range-label';
      rangeMinLabel.textContent = t('connection.buttplug.rangeMin');
      const rangeMinSlider = document.createElement('input');
      rangeMinSlider.type = 'range';
      rangeMinSlider.min = '0';
      rangeMinSlider.max = '99';
      rangeMinSlider.className = 'connection-panel__safety-slider';
      rangeMinSlider.setAttribute('aria-label', t('connection.buttplug.rangeMinAria'));
      const rangeMaxLabel = document.createElement('span');
      rangeMaxLabel.className = 'connection-panel__tcode-range-label';
      rangeMaxLabel.textContent = t('connection.buttplug.rangeMax');
      const rangeMaxSlider = document.createElement('input');
      rangeMaxSlider.type = 'range';
      rangeMaxSlider.min = '1';
      rangeMaxSlider.max = '100';
      rangeMaxSlider.className = 'connection-panel__safety-slider';
      rangeMaxSlider.setAttribute('aria-label', t('connection.buttplug.rangeMaxAria'));
      const rangeReadout = document.createElement('span');
      rangeReadout.className = 'connection-panel__safety-value';

      const currentRange = this.buttplugSync?.getDeviceRange(dev.index) || { min: 0, max: 100 };
      rangeMinSlider.value = String(currentRange.min);
      rangeMaxSlider.value = String(currentRange.max);
      rangeReadout.textContent = `${currentRange.min}-${currentRange.max}%`;

      const commitRange = () => {
        let mn = parseInt(rangeMinSlider.value, 10);
        let mx = parseInt(rangeMaxSlider.value, 10);
        // Prevent collapsed range (min >= max). Same pattern as the
        // TCode per-axis range commit — push whichever slider isn't
        // being dragged out of the way.
        if (mn >= mx) {
          if (document.activeElement === rangeMinSlider) {
            mn = mx - 1;
            rangeMinSlider.value = String(mn);
          } else {
            mx = mn + 1;
            rangeMaxSlider.value = String(mx);
          }
        }
        rangeReadout.textContent = `${mn}-${mx}%`;
        if (this.buttplugSync) this.buttplugSync.setDeviceRange(dev.index, mn, mx);
        this._saveButtplugDeviceSettings();

        // Live preview — jog THIS device to the boundary being dragged.
        // 0 and 100 are pre-transform, so the range we just set maps them
        // onto the min and max the readout is showing.
        const held = this._draggedBoundary(rangeMinSlider, rangeMaxSlider);
        if (held && dev.canLinear) {
          this._previewRange(() => {
            this.buttplugSync?.previewDevicePosition?.(
              dev.index, held === 'min' ? 0 : 100, PREVIEW_MOVE_MS,
            );
          });
        }
      };
      rangeMinSlider.addEventListener('input', commitRange);
      rangeMaxSlider.addEventListener('input', commitRange);

      rangeRow.appendChild(rangeMinLabel);
      rangeRow.appendChild(rangeMinSlider);
      rangeRow.appendChild(rangeMaxLabel);
      rangeRow.appendChild(rangeMaxSlider);
      rangeRow.appendChild(rangeReadout);
      row.appendChild(rangeRow);

      // Per-device output limits (cutoff) — a HARD floor/ceiling clamp,
      // distinct from Range above. Range RESCALES the stroke into a window;
      // Output limits PIN out-of-band values to the boundary and leave the
      // rest untouched (community request: "commands below 20 are ignored").
      // Same dual-slider shape so the control surface is familiar.
      const cutoffRow = document.createElement('div');
      cutoffRow.className = 'connection-panel__device-safety';
      const cutoffMinLabel = document.createElement('span');
      cutoffMinLabel.className = 'connection-panel__tcode-range-label';
      cutoffMinLabel.textContent = t('connection.buttplug.cutoffMin');
      const cutoffMinSlider = document.createElement('input');
      cutoffMinSlider.type = 'range';
      cutoffMinSlider.min = '0';
      cutoffMinSlider.max = '99';
      cutoffMinSlider.className = 'connection-panel__safety-slider';
      cutoffMinSlider.setAttribute('aria-label', t('connection.buttplug.cutoffMinAria'));
      const cutoffMaxLabel = document.createElement('span');
      cutoffMaxLabel.className = 'connection-panel__tcode-range-label';
      cutoffMaxLabel.textContent = t('connection.buttplug.cutoffMax');
      const cutoffMaxSlider = document.createElement('input');
      cutoffMaxSlider.type = 'range';
      cutoffMaxSlider.min = '1';
      cutoffMaxSlider.max = '100';
      cutoffMaxSlider.className = 'connection-panel__safety-slider';
      cutoffMaxSlider.setAttribute('aria-label', t('connection.buttplug.cutoffMaxAria'));
      const cutoffReadout = document.createElement('span');
      cutoffReadout.className = 'connection-panel__safety-value';

      const currentCutoff = this.buttplugSync?.getDeviceCutoff(dev.index) || { min: 0, max: 100 };
      cutoffMinSlider.value = String(currentCutoff.min);
      cutoffMaxSlider.value = String(currentCutoff.max);
      cutoffReadout.textContent = `${currentCutoff.min}-${currentCutoff.max}%`;

      const commitCutoff = () => {
        let mn = parseInt(cutoffMinSlider.value, 10);
        let mx = parseInt(cutoffMaxSlider.value, 10);
        if (mn >= mx) {  // prevent collapsed window (same pattern as Range)
          if (document.activeElement === cutoffMinSlider) {
            mn = mx - 1;
            cutoffMinSlider.value = String(mn);
          } else {
            mx = mn + 1;
            cutoffMaxSlider.value = String(mx);
          }
        }
        cutoffReadout.textContent = `${mn}-${mx}%`;
        if (this.buttplugSync) this.buttplugSync.setDeviceCutoff(dev.index, mn, mx);
        this._saveButtplugDeviceSettings();
      };
      cutoffMinSlider.addEventListener('input', commitCutoff);
      cutoffMaxSlider.addEventListener('input', commitCutoff);

      cutoffRow.appendChild(cutoffMinLabel);
      cutoffRow.appendChild(cutoffMinSlider);
      cutoffRow.appendChild(cutoffMaxLabel);
      cutoffRow.appendChild(cutoffMaxSlider);
      cutoffRow.appendChild(cutoffReadout);
      row.appendChild(cutoffRow);

      // Safety section — max cap + ramp-up. Shared by e-stim and flywheel
      // MACHINES: both need a hard ceiling and a gentle start, and both read
      // their values from the same `_applyScalarSafety` path in the sync
      // engine. For a machine the cap is a safety limit, not a preference.
      if (dev.canScalar || dev.canOscillate) {
        const safetySection = document.createElement('div');
        safetySection.className = 'connection-panel__device-safety-section';

        const maxRow = document.createElement('div');
        maxRow.className = 'connection-panel__device-safety';
        const maxLabel = document.createElement('span');
        maxLabel.textContent = t('connection.buttplug.safetyCap');
        const maxVal = document.createElement('span');
        maxVal.className = 'connection-panel__safety-value';
        const currentMax = this.buttplugSync?.getMaxIntensity(dev.index) ?? 70;
        maxVal.textContent = `${currentMax}%`;
        if (currentMax >= 70) maxVal.classList.add('connection-panel__safety-value--warn');
        const maxSlider = document.createElement('input');
        maxSlider.type = 'range';
        maxSlider.min = '0';
        maxSlider.max = '100';
        maxSlider.value = String(currentMax);
        maxSlider.className = 'connection-panel__safety-slider';
        // Soft visual warn at ≥ 70 % — was 80 %, but for a safety-critical
        // control the user should see the heightened-risk threshold well
        // before the hard confirm at 90 % (Shneiderman #5 prevent errors).
        maxSlider.addEventListener('input', () => {
          const v = parseInt(maxSlider.value, 10);
          maxVal.textContent = `${v}%`;
          if (v >= 70) maxVal.classList.add('connection-panel__safety-value--warn');
          else maxVal.classList.remove('connection-panel__safety-value--warn');
        });
        // The cap the device holds now: what Cancel puts back, and what a
        // change is compared with. Only RAISING the cap above 90 % asks
        // (FT-058; also in v0.9.2): it asked whenever the new value was over
        // 90, so lowering 100 -> 99 with the arrow keys asked to confirm a
        // SAFER setting, and Cancel then dropped the cap to 70, a value the
        // user never chose.
        let committedCap = currentMax;
        maxSlider.addEventListener('change', async () => {
          const v = parseInt(maxSlider.value, 10);
          const prev = this.buttplugSync?.getMaxIntensity(dev.index) ?? committedCap;
          if (v > 90 && v > prev) {
            const { Modal } = await import('./modal.js');
            // These controls show for every oscillating device, not only
            // e-stim (a Svakom Jordan, a Hismith), so the text says
            // "device", and the button names the action (V74, V76, #359).
            const confirmed = await Modal.confirm(
              t('connection.buttplug.highIntensityTitle'),
              t('connection.buttplug.highIntensityBody', { percent: v }),
              { confirmText: t('connection.buttplug.highIntensityConfirm', { percent: v }) },
            );
            if (!confirmed) {
              // Back to the cap it had: nothing changes on Cancel.
              maxSlider.value = String(prev);
              maxVal.textContent = `${prev}%`;
              maxVal.classList.toggle('connection-panel__safety-value--warn', prev >= 70);
              if (this.buttplugSync) this.buttplugSync.setMaxIntensity(dev.index, prev);
              committedCap = prev;
              this._saveButtplugDeviceSettings();
              return;
            }
          }
          if (this.buttplugSync) this.buttplugSync.setMaxIntensity(dev.index, v);
          committedCap = v;
          this._saveButtplugDeviceSettings();
        });
        maxRow.appendChild(maxLabel);
        maxRow.appendChild(maxSlider);
        maxRow.appendChild(maxVal);
        safetySection.appendChild(maxRow);

        const rampLabel = document.createElement('label');
        rampLabel.className = 'connection-panel__device-toggle';
        const rampCheck = document.createElement('input');
        rampCheck.type = 'checkbox';
        rampCheck.checked = this.buttplugSync?.getRampUp(dev.index) ?? true;
        rampCheck.addEventListener('change', () => {
          if (this.buttplugSync) {
            this.buttplugSync.setRampUp(dev.index, rampCheck.checked);
            this._saveButtplugDeviceSettings();
          }
        });
        rampLabel.appendChild(rampCheck);
        rampLabel.appendChild(document.createTextNode(' ' + t('connection.buttplug.rampUp')));
        safetySection.appendChild(rampLabel);

        row.appendChild(safetySection);
      }

      // Comfort / utility controls. Manual only — a heater is a setting you
      // pick once, and a binary dispenser fired per action would empty
      // itself. Never routed from the funscript; see the Device Specs note.
      if (dev.canHeat || dev.canSpray) {
        const utility = document.createElement('div');
        utility.className = 'connection-panel__device-safety';

        if (dev.canHeat) {
          const heatLabel = document.createElement('label');
          heatLabel.className = 'connection-panel__device-toggle';
          const heatCheck = document.createElement('input');
          heatCheck.type = 'checkbox';
          heatCheck.checked = false;   // devices power up cold; do not imply state we did not set
          heatCheck.addEventListener('change', async () => {
            const res = await this.buttplug?.sendHeat(dev.index, heatCheck.checked);
            if (res && res.ok === false) {
              heatCheck.checked = !heatCheck.checked;   // it did not happen; do not pretend it did
              const { showToast } = await import('../js/toast.js');
              showToast(t('connection.buttplug.heatFailed'), 'warn');
            }
          });
          heatLabel.appendChild(heatCheck);
          heatLabel.appendChild(document.createTextNode(' ' + t('connection.buttplug.heater')));
          utility.appendChild(heatLabel);
        }

        if (dev.canSpray) {
          const sprayBtn = document.createElement('button');
          sprayBtn.className = 'connection-panel__device-test';
          sprayBtn.textContent = t('connection.buttplug.spray');
          sprayBtn.addEventListener('click', async () => {
            sprayBtn.disabled = true;   // it self-stops after a burst; block a queue of pulses
            try {
              const res = await this.buttplug?.sendSpray(dev.index);
              if (res && res.ok === false) {
                const { showToast } = await import('../js/toast.js');
                showToast(t('connection.buttplug.sprayFailed'), 'warn');
              }
            } finally {
              sprayBtn.disabled = false;
            }
          });
          utility.appendChild(sprayBtn);
        }

        row.appendChild(utility);
      }

      list.appendChild(row);
    }

    // Restore saved invert settings
    this._loadButtplugDeviceSettings();

    // Apply vib control disabled state if multi-axis vib is active
    this.updateVibControlState();
  }

  /**
   * Queue one live jog for a range boundary the user is dragging.
   *
   * `send` is a thunk so the caller decides which device API to hit — the
   * three families have nothing in common at the call site, and the rate
   * limit is what they need to share. Off when the user has switched the
   * preview off; a missing key means on (the store default).
   *
   * @param {() => void} send
   */
  _previewRange(send) {
    if (this.settings?.get('player.rangeLivePreview') === false) return;
    this._rangePreview.request(send);
  }

  /**
   * A T-Code limit or cutoff slider was let go (wireless12xy #510): an axis
   * no script or generated motion drives eases to the middle of its new
   * limits (TCodeSync.restAxis). Through the live preview's rate limit, so
   * it replaces a jog still queued from the drag instead of landing before
   * it. A driven axis asks for nothing, so the drag's last jog still goes.
   *
   * @param {string} tcode
   */
  _restTCodeAxis(tcode) {
    if (!this.tcodeSync?.canRestAxis?.(tcode)) return;
    this._rangePreview.request(() => { this.tcodeSync?.restAxis?.(tcode); });
  }

  /**
   * Which boundary of a min/max pair the user is currently holding, or null
   * when neither has focus — a programmatic commit (loading saved settings,
   * a reset button) must not move the device.
   *
   * @returns {'min'|'max'|null}
   */
  _draggedBoundary(minEl, maxEl) {
    const active = document.activeElement;
    if (active === minEl) return 'min';
    if (active === maxEl) return 'max';
    return null;
  }

  async _testDevice(dev) {
    if (!this.buttplug || this._testingDevice) return;
    this._testingDevice = true;
    const idx = dev.index;
    try {
      if (dev.canLinear) {
        await this.buttplug.sendLinear(idx, 0, 300);
        await new Promise(r => setTimeout(r, 350));
        await this.buttplug.sendLinear(idx, 80, 400);
        await new Promise(r => setTimeout(r, 450));
        await this.buttplug.sendLinear(idx, 20, 400);
        await new Promise(r => setTimeout(r, 450));
        await this.buttplug.sendLinear(idx, 50, 300);
      } else if (dev.canVibrate) {
        await this.buttplug.sendVibrate(idx, 30);
        await new Promise(r => setTimeout(r, 400));
        await this.buttplug.sendVibrate(idx, 70);
        await new Promise(r => setTimeout(r, 400));
        await this.buttplug.sendVibrate(idx, 0);
      } else if (dev.canRotate) {
        await this.buttplug.sendRotate(idx, 40, true);
        await new Promise(r => setTimeout(r, 500));
        await this.buttplug.sendRotate(idx, 40, false);
        await new Promise(r => setTimeout(r, 500));
        await this.buttplug.sendRotate(idx, 0);
      } else if (dev.canOscillate) {
        // Machine test: ramped spin-up, capped by the user's safety limit.
        // The old version sent a flat 20% "without spinning a flywheel up",
        // which is precisely why it could not tell a working machine from a
        // dead one — below roughly a third power these do not turn at all.
        const cap = this.buttplugSync?.getMaxIntensity(idx) ?? 100;
        const result = await this.buttplug.testOscillate(idx, cap);
        if (result && result.ok === false) {
          console.warn('[Test] Machine test failed:', result.error);
        }
      } else if (dev.canScalar) {
        // E-stim test: very gentle pulse, respecting safety cap
        const cap = this.buttplugSync?.getMaxIntensity(idx) ?? 70;
        const testIntensity = Math.min(20, cap);
        await this.buttplug.sendScalar(idx, testIntensity);
        await new Promise(r => setTimeout(r, 500));
        await this.buttplug.sendScalar(idx, 0);
      }
    } catch (err) {
      console.warn('[Test] Device test failed:', err.message);
    } finally {
      this._testingDevice = false;
    }
  }

  _makeBadge(text, variant) {
    const badge = document.createElement('span');
    badge.className = 'connection-panel__device-badge';
    if (variant) badge.classList.add(`connection-panel__device-badge--${variant}`);
    badge.textContent = text;
    return badge;
  }

  /** What a device row's Source select shows: its axis, or "Custom routing"
   *  while a route holds it (a synthetic CR axis is no option of its own). */
  _buttplugSourceValue(dev) {
    const assignment = this.buttplugSync?.getAxisAssignment(dev.index) || 'L0';
    const isCustomRouted = this.buttplugSync?._customRoutingActive && String(assignment).startsWith('CR');
    return isCustomRouted ? '__custom__' : assignment;
  }

  _makeModeSelect(dev, type, title, defaultMode, getter, setter) {
    const modeSelect = document.createElement('select');
    modeSelect.className = 'connection-panel__device-select connection-panel__vib-control';
    // Which mode this select sets: vibe / rotate / oscillate / scalar (E-03).
    modeSelect.dataset.control = type;
    modeSelect.title = title;
    const modes = [
      { value: 'speed', label: t('connection.buttplug.modeSpeed') },
      { value: 'position', label: t('connection.buttplug.modePosition') },
      { value: 'intensity', label: t('connection.buttplug.modeHybrid') },
    ];
    for (const m of modes) {
      const opt = document.createElement('option');
      opt.value = m.value;
      opt.textContent = m.label;
      modeSelect.appendChild(opt);
    }
    modeSelect.value = getter() || defaultMode;
    modeSelect.addEventListener('change', () => {
      setter(modeSelect.value);
      this._saveButtplugDeviceSettings();
    });
    return modeSelect;
  }

  _saveButtplugDeviceSettings() {
    if (!this.buttplug || !this.buttplugSync) return;
    const perDevice = {};
    for (const dev of this.buttplug.devices) {
      const settings = {};
      if (this.buttplugSync.isInverted(dev.index)) settings.inverted = true;
      const axisAssignment = this.buttplugSync.getAxisAssignment(dev.index);
      // Don't persist CR-prefixed axes — those are synthetic identifiers
      // belonging to a specific video's custom routing, not a per-device
      // user choice. Persisting them would silently filter the device out
      // of the main-stroke loop on the NEXT video (since assigned !== 'L0').
      const isCustomRouteAxis = typeof axisAssignment === 'string' && axisAssignment.startsWith('CR');
      if (axisAssignment !== 'L0' && !isCustomRouteAxis) {
        settings.axisAssignment = axisAssignment;
      } else if (this.buttplugSync._customRoutingActive && this.buttplugSync._axisAssignmentMap.has(dev.index) && !isCustomRouteAxis) {
        settings.axisAssignment = 'L0';
      }
      const vibeMode = this.buttplugSync.getVibeMode(dev.index);
      if (vibeMode !== 'speed') settings.vibeMode = vibeMode;
      const scalarMode = this.buttplugSync.getScalarMode(dev.index);
      if (scalarMode !== 'position') settings.scalarMode = scalarMode;
      const rotateMode = this.buttplugSync.getRotateMode(dev.index);
      if (rotateMode !== 'speed') settings.rotateMode = rotateMode;
      const oscillateMode = this.buttplugSync.getOscillateMode(dev.index);
      if (oscillateMode !== 'speed') settings.oscillateMode = oscillateMode;
      const maxIntensity = this.buttplugSync.getMaxIntensity(dev.index);
      if (maxIntensity !== 70) settings.maxIntensity = maxIntensity;
      const rampUp = this.buttplugSync.getRampUp(dev.index);
      if (!rampUp) settings.rampUp = false;
      // Per-device range: persist only if non-default. Keeps existing
      // user configs lean and means an absent `range` key reliably
      // means "no remap" rather than "missing or defaults".
      const range = this.buttplugSync.getDeviceRange(dev.index);
      if (range && (range.min !== 0 || range.max !== 100)) {
        settings.range = { min: range.min, max: range.max };
      }
      // Per-device output cutoff (hard clamp): persist only if non-default.
      const cutoff = this.buttplugSync.getDeviceCutoff(dev.index);
      if (cutoff && (cutoff.min !== 0 || cutoff.max !== 100)) {
        settings.cutoff = { min: cutoff.min, max: cutoff.max };
      }
      if (Object.keys(settings).length > 0) {
        // Key by index:name — stable across sessions (Intiface preserves device indices)
        // Allows two identical devices to have separate settings
        perDevice[`${dev.index}:${dev.name}`] = settings;
      }
    }
    this.settings.set('buttplug.deviceSettings', perDevice);
  }

  _loadButtplugDeviceSettings() {
    if (!this.buttplug || !this.buttplugSync) return;
    const perDevice = this.settings.get('buttplug.deviceSettings') || {};
    const devices = this.buttplug.devices;

    for (const dev of devices) {
      // Try index:name key first (new format), fall back to name-only (backwards compat)
      const saved = perDevice[`${dev.index}:${dev.name}`] || perDevice[dev.name];
      if (saved) {
        // Defensive: ignore stale CR-prefixed assignments that may have
        // been written before the save-side filter existed. Re-applying
        // a synthetic axis here would filter the device out of the main
        // loop on the current (possibly unrouted) video.
        //
        // ALSO skip when custom routing is active for the current video.
        // `_loadCustomRouting` has already called `setAxisAssignment` for
        // every routed device; applying a stale per-device axis here
        // (typically an `L0`/`L1` left over from an earlier multi-axis
        // session) would clobber the route's `CR1`/`CR2`/... assignment
        // and leave the second device in a 2+-device routing setup
        // silently unassigned. This is the "two-Handy custom routing
        // doesn't work for the second device" bug.
        if (
          saved.axisAssignment
          && !String(saved.axisAssignment).startsWith('CR')
          && !this.buttplugSync._customRoutingActive
        ) {
          // Suction left V2 for A1 (multi-axis.js; the player follows since
          // the block C fix-up): a device saved on "Suction (V2)" keeps
          // getting the suction script. Nothing is rewritten on disk here.
          const axis = saved.axisAssignment === 'V2' ? 'A1' : saved.axisAssignment;
          this.buttplugSync.setAxisAssignment(dev.index, axis);
        }
        if (saved.inverted) this.buttplugSync.setInverted(dev.index, true);
        if (saved.vibeMode) this.buttplugSync.setVibeMode(dev.index, saved.vibeMode);
        if (saved.scalarMode) this.buttplugSync.setScalarMode(dev.index, saved.scalarMode);
        if (saved.rotateMode) this.buttplugSync.setRotateMode(dev.index, saved.rotateMode);
        if (saved.oscillateMode) this.buttplugSync.setOscillateMode(dev.index, saved.oscillateMode);
        if (saved.maxIntensity !== undefined) this.buttplugSync.setMaxIntensity(dev.index, saved.maxIntensity);
        if (saved.rampUp === false) this.buttplugSync.setRampUp(dev.index, false);
        // Per-device range: only apply if both min and max are finite
        // numbers. Defensive against a malformed config where the field
        // exists but the values are NaN / strings / etc.
        if (saved.range
          && Number.isFinite(saved.range.min)
          && Number.isFinite(saved.range.max)) {
          this.buttplugSync.setDeviceRange(dev.index, saved.range.min, saved.range.max);
        }
        // Per-device output cutoff (hard clamp). Same defensive guard.
        if (saved.cutoff
          && Number.isFinite(saved.cutoff.min)
          && Number.isFinite(saved.cutoff.max)) {
          this.buttplugSync.setDeviceCutoff(dev.index, saved.cutoff.min, saved.cutoff.max);
        }
      }
    }

    // Update UI controls to match loaded settings
    const rows = this._panel.querySelectorAll('.connection-panel__device-row');
    rows.forEach((row, i) => {
      if (i >= devices.length) return;
      const dev = devices[i];
      const invertCb = row.querySelector('.connection-panel__device-toggle input');
      if (invertCb) invertCb.checked = this.buttplugSync.isInverted(dev.index);
      // Each select by its own role (E-03; also in v0.9.2). This looked up
      // the FIRST `.connection-panel__device-select` in the row, which is the
      // Source select, and set it to the vibe mode ('speed'): no such option,
      // so Source showed blank for every device, the axis chosen was never
      // shown, and the vibe-mode select itself was never synced.
      const sourceSelect = row.querySelector('select[data-control="source"]');
      if (sourceSelect) sourceSelect.value = this._buttplugSourceValue(dev);
      const modes = {
        vibe: () => this.buttplugSync.getVibeMode(dev.index),
        rotate: () => this.buttplugSync.getRotateMode(dev.index),
        oscillate: () => this.buttplugSync.getOscillateMode(dev.index),
        scalar: () => this.buttplugSync.getScalarMode(dev.index),
      };
      for (const [type, get] of Object.entries(modes)) {
        const modeSelect = row.querySelector(`select[data-control="${type}"]`);
        if (modeSelect) modeSelect.value = get() || (type === 'scalar' ? 'position' : 'speed');
      }
    });
  }

  _showVibeModeHelp(anchorEl) {
    // Remove any existing tooltip
    this._panel.querySelector('.connection-panel__vibe-help')?.remove();

    const tooltip = document.createElement('div');
    tooltip.className = 'connection-panel__vibe-help';
    tooltip.innerHTML = `
      <div class="connection-panel__vibe-help-title">${t('connection.vibeHelp.title')}</div>
      <div class="connection-panel__vibe-help-section">${t('connection.vibeHelp.speed')}</div>
      <div class="connection-panel__vibe-help-section">${t('connection.vibeHelp.position')}</div>
      <div class="connection-panel__vibe-help-section">${t('connection.vibeHelp.hybrid')}</div>
      <div class="connection-panel__vibe-help-section" style="margin-top:6px;border-top:1px solid rgba(255,255,255,0.1);padding-top:6px;">${t('connection.vibeHelp.invert')}</div>
    `;

    // Close on click anywhere
    this._vibeHelpCloseHandler = () => {
      tooltip.remove();
      document.removeEventListener('click', this._vibeHelpCloseHandler);
      this._vibeHelpCloseHandler = null;
    };
    setTimeout(() => document.addEventListener('click', this._vibeHelpCloseHandler), 0);

    // Append to panel (not parent) so it isn't clipped by overflow
    this._panel.appendChild(tooltip);

    // Position to the left of the info button, vertically centered
    const btnRect = anchorEl.getBoundingClientRect();
    const panelRect = this._panel.getBoundingClientRect();
    const tooltipWidth = 260;

    let left = btnRect.left - panelRect.left - tooltipWidth - 8;
    let top = btnRect.top - panelRect.top - 40;

    // If it would go off the left edge, flip to the right
    if (left < 0) {
      left = btnRect.right - panelRect.left + 8;
    }

    // Clamp vertically so it doesn't overflow the panel bottom
    const maxTop = panelRect.height - tooltip.offsetHeight - 8;
    if (maxTop > 0 && top > maxTop) top = maxTop;
    if (top < 4) top = 4;

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  _showButtplugError(message) {
    console.error('[ConnectionPanel/Buttplug]', message);
    const text = this._panel.querySelector('#bp-connection-status-text');
    if (text) text.textContent = message;
  }

  // --- Settings tab (Phase 4 of i18n rollout) ---

  // --- TCode (serial / UDP / WebSocket) ---

  /**
   * Show only the input fields relevant to the selected transport. Pure
   * UI concern — no state writes. Wired to the #tcode-transport-select
   * change event in _bindEvents.
   */
  _onTCodeTransportChange() {
    const kind = this._panel.querySelector('#tcode-transport-select')?.value || 'serial';
    const serial = this._panel.querySelector('#tcode-serial-fields');
    const udp = this._panel.querySelector('#tcode-udp-fields');
    const ws = this._panel.querySelector('#tcode-ws-fields');
    if (serial) serial.hidden = kind !== 'serial';
    if (udp) udp.hidden = kind !== 'udp';
    if (ws) ws.hidden = kind !== 'websocket';
  }

  async _onTCodeConnect() {
    if (!this.tcodeManager) return;

    if (this.tcodeManager.connected) {
      await this.tcodeManager.disconnect();
      this._updateTCodeStatus('disconnected');
      return;
    }

    const kind = this._panel.querySelector('#tcode-transport-select')?.value || 'serial';
    const text = this._panel.querySelector('#tcode-status-text');

    let opts;
    if (kind === 'serial') {
      const portSelect = this._panel.querySelector('#tcode-port-select');
      const baudSelect = this._panel.querySelector('#tcode-baud-select');
      const portPath = portSelect?.value || '';
      const baudRate = parseInt(baudSelect?.value, 10) || 115200;
      if (!portPath) {
        this._updateTCodeStatus('disconnected');
        if (text) text.textContent = t('connection.tcode.errSelectPort');
        return;
      }
      opts = { path: portPath, baudRate };
    } else if (kind === 'udp') {
      const host = this._panel.querySelector('#tcode-udp-host')?.value.trim() || '';
      const port = parseInt(this._panel.querySelector('#tcode-udp-port')?.value, 10);
      if (!host) {
        this._updateTCodeStatus('disconnected');
        if (text) text.textContent = t('connection.tcode.errEnterHost');
        return;
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        this._updateTCodeStatus('disconnected');
        if (text) text.textContent = t('connection.tcode.errInvalidPort');
        return;
      }
      opts = { host, port };
    } else if (kind === 'websocket') {
      const url = this._panel.querySelector('#tcode-ws-url')?.value.trim() || '';
      if (!/^wss?:\/\//.test(url)) {
        this._updateTCodeStatus('disconnected');
        if (text) text.textContent = t('connection.tcode.errInvalidUrl');
        return;
      }
      opts = { url };
    } else {
      return;
    }

    this._connectFailure.tcode = null;
    this._updateTCodeStatus('connecting');
    const success = await this.tcodeManager.connect(kind, opts);

    // A failed connect reports only through onError. With nothing wired the
    // tab read "Connecting…" with an amber LED for good; then "Not
    // connected" with no reason (FT-060). It now says why, and a toast says
    // it too, since the tab may be scrolled or the panel closed.
    if (!success) {
      if (this._connectFailure.tcode) {
        this._updateTCodeStatus('error');
        showToast(this._connectFailureText('tcode'), 'error', 6000);
      } else {
        this._updateTCodeStatus('disconnected');
      }
    }

    if (success) {
      // Persist per-transport so the next launch restores the right inputs.
      this.settings.set('tcode.transport', kind);
      if (kind === 'serial') {
        this.settings.set('tcode.port', opts.path);
        this.settings.set('tcode.baudRate', opts.baudRate);
      } else if (kind === 'udp') {
        this.settings.set('tcode.udpHost', opts.host);
        this.settings.set('tcode.udpPort', opts.port);
      } else if (kind === 'websocket') {
        this.settings.set('tcode.wsUrl', opts.url);
      }
    }
  }

  async _refreshTCodePorts(selectPort) {
    if (!this.tcodeManager) return;
    const ports = await this.tcodeManager.listPorts();
    const select = this._panel.querySelector('#tcode-port-select');
    if (!select) return;

    select.innerHTML = '';
    if (ports.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = t('connection.tcode.noPorts');
      select.appendChild(opt);
    } else {
      for (const p of ports) {
        const opt = document.createElement('option');
        opt.value = p.path;
        opt.textContent = p.manufacturer ? `${p.path} — ${p.manufacturer}` : p.path;
        select.appendChild(opt);
      }
      if (selectPort) select.value = selectPort;
    }
  }

  _updateTCodeStatus(status) {
    this._lastStatus.tcode = status;
    const led = this._panel.querySelector('#tcode-led');
    const text = this._panel.querySelector('#tcode-status-text');
    const btn = this._panel.querySelector('#tcode-connect-btn');
    const axisSection = this._panel.querySelector('#tcode-axis-settings');

    this._setTabLedState('tcode', status);
    if (led) {
      led.className = 'connection-panel__led';
      if (status === 'connected') led.classList.add('connection-panel__led--connected');
      else if (status === 'connecting') led.classList.add('connection-panel__led--connecting');
    }
    if (status === 'connected') this._tcodeEverConnected = true;
    if (led && status === 'error') led.classList.add('connection-panel__led--error');
    if (text) {
      text.textContent = status === 'connected' ? t('connection.status.connected')
        : status === 'connecting' ? t('connection.status.connecting')
        : status === 'error' ? this._connectFailureText('tcode')
        : (this._tcodeEverConnected ? t('connection.status.disconnected') : t('connection.status.notConnected'));
    }
    if (btn) {
      btn.textContent = status === 'connected' ? t('connection.btn.disconnect') : t('connection.btn.connect');
    }
    // Go home only means something with a device to move (#384, #389).
    const homeBtn = this._panel.querySelector('#tcode-home-btn');
    if (homeBtn) homeBtn.hidden = status !== 'connected' || !this._onTCodeGoHome;
    if (axisSection) {
      axisSection.hidden = status !== 'connected';
      if (status === 'connected') this._renderTCodeAxes();
    }
  }

  /**
   * Read saved `tcode.axes` settings and push each axis's enabled/range into
   * tcodeSync so the engine applies them regardless of whether the panel has
   * been opened. Safe to call multiple times — setAxisRange/setAxisEnabled
   * are idempotent.
   */
  _applyTCodeAxisSettings() {
    if (!this.tcodeSync) return;
    const saved = this.settings.get('tcode.axes') || {};
    for (const { tcode } of TCODE_UI_AXES) {
      const cfg = saved[tcode] || {};
      const enabled = cfg.enabled !== false;  // default on
      const min = Number.isFinite(cfg.min) ? cfg.min : 0;
      const max = Number.isFinite(cfg.max) ? cfg.max : 100;
      const inverted = cfg.inverted === true;  // default false; missing → false
      const cutMin = Number.isFinite(cfg.cutoffMin) ? cfg.cutoffMin : 0;
      const cutMax = Number.isFinite(cfg.cutoffMax) ? cfg.cutoffMax : 100;
      this.tcodeSync.setAxisEnabled(tcode, enabled);
      this.tcodeSync.setAxisRange(tcode, min, max);
      this.tcodeSync.setAxisInverted(tcode, inverted);
      this.tcodeSync.setAxisCutoff(tcode, cutMin, cutMax);
      // Per-axis Scale and curve (pallokala2 #508); absent = as before.
      this.tcodeSync.setAxisScale?.(tcode, Number.isFinite(cfg.scale) ? cfg.scale : null);
      this.tcodeSync.setAxisCurve?.(tcode, cfg.curve || null);
      // Generated motion is opt-in per axis; absent config means "scripted",
      // which setAxisMotion(null) clears back to.
      this.tcodeSync.setAxisMotion(tcode, cfg.motion || null);
    }
  }

  /**
   * Render the per-axis enable + min/max range controls into #tcode-axis-list.
   * Idempotent — clears the container first, so it's safe to call on every
   * connect. Values reflect saved settings; edits persist immediately and push
   * through to tcodeSync so live playback reflects the new range.
   */
  _renderTCodeAxes() {
    const list = this._panel.querySelector('#tcode-axis-list');
    if (!list) return;

    list.replaceChildren();
    const saved = this.settings.get('tcode.axes') || {};

    for (const axisDef of TCODE_UI_AXES) {
      const { tcode, type } = axisDef;
      const label = axisDef.labelKey ? t(axisDef.labelKey) : axisDef.label;
      const cfg = saved[tcode] || {};
      const enabled = cfg.enabled !== false;
      const min = Number.isFinite(cfg.min) ? cfg.min : 0;
      const max = Number.isFinite(cfg.max) ? cfg.max : 100;
      const inverted = cfg.inverted === true;
      const cutMin = Number.isFinite(cfg.cutoffMin) ? cfg.cutoffMin : 0;
      const cutMax = Number.isFinite(cfg.cutoffMax) ? cfg.cutoffMax : 100;

      const row = document.createElement('div');
      row.className = 'connection-panel__tcode-axis-row';
      row.dataset.axis = tcode;
      if (!enabled) row.classList.add('connection-panel__tcode-axis-row--disabled');

      // Header: enable toggle + axis code + human label + type pill
      const head = document.createElement('div');
      head.className = 'connection-panel__tcode-axis-head';

      const toggleLabel = document.createElement('label');
      toggleLabel.className = 'connection-panel__device-toggle';
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.checked = enabled;
      toggleLabel.appendChild(toggle);
      const codeSpan = document.createElement('span');
      codeSpan.className = 'connection-panel__tcode-axis-code';
      codeSpan.textContent = tcode;
      toggleLabel.appendChild(codeSpan);
      const labelSpan = document.createElement('span');
      labelSpan.className = 'connection-panel__tcode-axis-label';
      labelSpan.textContent = label;
      toggleLabel.appendChild(labelSpan);
      head.appendChild(toggleLabel);

      const typePill = document.createElement('span');
      typePill.className = `connection-panel__tcode-axis-type connection-panel__tcode-axis-type--${type}`;
      typePill.textContent = t(`connection.tcode.type.${type}`);
      head.appendChild(typePill);

      // Per-axis invert checkbox — sits in the header next to the type
      // pill, parallel to the Buttplug per-device invert pattern. Common
      // use: physically mounted OSR2/SR6 where one rotation axis reads
      // reversed due to mount orientation. Affects only the current
      // axis's value stream; other axes are independent.
      const invertLabel = document.createElement('label');
      invertLabel.className = 'connection-panel__device-toggle connection-panel__tcode-axis-invert';
      const invertCheck = document.createElement('input');
      invertCheck.type = 'checkbox';
      invertCheck.checked = inverted;
      if (!enabled) invertCheck.disabled = true;
      invertLabel.appendChild(invertCheck);
      invertLabel.appendChild(document.createTextNode(' ' + t('connection.tcode.invert')));
      head.appendChild(invertLabel);

      row.appendChild(head);

      // Range: min slider + max slider + live readout
      const rangeRow = document.createElement('div');
      rangeRow.className = 'connection-panel__device-safety';

      const minLabel = document.createElement('span');
      minLabel.textContent = t('connection.tcode.min');
      minLabel.className = 'connection-panel__tcode-range-label';
      const minSlider = document.createElement('input');
      minSlider.type = 'range';
      minSlider.min = '0';
      minSlider.max = '99';
      minSlider.value = String(min);
      minSlider.className = 'connection-panel__safety-slider';
      if (!enabled) minSlider.disabled = true;

      const maxLabel = document.createElement('span');
      maxLabel.textContent = t('connection.tcode.max');
      maxLabel.className = 'connection-panel__tcode-range-label';
      const maxSlider = document.createElement('input');
      maxSlider.type = 'range';
      maxSlider.min = '1';
      maxSlider.max = '100';
      maxSlider.value = String(max);
      maxSlider.className = 'connection-panel__safety-slider';
      if (!enabled) maxSlider.disabled = true;

      const valReadout = document.createElement('span');
      valReadout.className = 'connection-panel__safety-value';
      valReadout.textContent = `${min}-${max}%`;

      const commit = () => {
        let mn = parseInt(minSlider.value, 10);
        let mx = parseInt(maxSlider.value, 10);
        // Clamp so min < max (prevents collapsed range that would freeze the axis)
        if (mn >= mx) {
          if (document.activeElement === minSlider) {
            mn = mx - 1;
            minSlider.value = String(mn);
          } else {
            mx = mn + 1;
            maxSlider.value = String(mx);
          }
        }
        valReadout.textContent = `${mn}-${mx}%`;
        if (this.tcodeSync) this.tcodeSync.setAxisRange(tcode, mn, mx);

        // Live preview on the axis whose slider is being dragged. Position
        // axes only — a vibrate channel has an intensity, not a place you
        // can feel your way to, which is what this feedback is for.
        const held = this._draggedBoundary(minSlider, maxSlider);
        if (held && type === 'linear') {
          this._previewRange(() => {
            this.tcodeSync?.previewAxisPosition?.(
              tcode, held === 'min' ? 0 : 100, PREVIEW_MOVE_MS,
            );
          });
        }

        this._saveTCodeAxis(tcode, {
          enabled: toggle.checked,
          min: mn,
          max: mx,
          inverted: invertCheck.checked,
        });
      };
      minSlider.addEventListener('input', commit);
      maxSlider.addEventListener('input', commit);
      // Let go of a limit: an axis nothing drives eases to the middle of its
      // new limits, where it rests (wireless12xy #510).
      minSlider.addEventListener('change', () => this._restTCodeAxis(tcode));
      maxSlider.addEventListener('change', () => this._restTCodeAxis(tcode));

      toggle.addEventListener('change', () => {
        const on = toggle.checked;
        minSlider.disabled = !on;
        maxSlider.disabled = !on;
        invertCheck.disabled = !on;
        row.classList.toggle('connection-panel__tcode-axis-row--disabled', !on);
        if (this.tcodeSync) this.tcodeSync.setAxisEnabled(tcode, on);
        this._saveTCodeAxis(tcode, {
          enabled: on,
          min: parseInt(minSlider.value, 10),
          max: parseInt(maxSlider.value, 10),
          inverted: invertCheck.checked,
        });
      });

      invertCheck.addEventListener('change', () => {
        if (this.tcodeSync) this.tcodeSync.setAxisInverted(tcode, invertCheck.checked);
        this._saveTCodeAxis(tcode, {
          enabled: toggle.checked,
          min: parseInt(minSlider.value, 10),
          max: parseInt(maxSlider.value, 10),
          inverted: invertCheck.checked,
        });
      });

      rangeRow.appendChild(minLabel);
      rangeRow.appendChild(minSlider);
      rangeRow.appendChild(maxLabel);
      rangeRow.appendChild(maxSlider);
      rangeRow.appendChild(valReadout);
      row.appendChild(rangeRow);

      // Output limits (cutoff): a hard floor/ceiling clamp, distinct from
      // Range above. Range RESCALES into a window; cutoff PINS out-of-band
      // values to the boundary and leaves the rest untouched.
      const cutoffRow = document.createElement('div');
      cutoffRow.className = 'connection-panel__device-safety';

      const cMinLabel = document.createElement('span');
      cMinLabel.textContent = t('connection.tcode.cutoffMin');
      cMinLabel.className = 'connection-panel__tcode-range-label';
      const cMinSlider = document.createElement('input');
      cMinSlider.type = 'range';
      cMinSlider.min = '0';
      cMinSlider.max = '99';
      cMinSlider.value = String(cutMin);
      cMinSlider.className = 'connection-panel__safety-slider';
      if (!enabled) cMinSlider.disabled = true;

      const cMaxLabel = document.createElement('span');
      cMaxLabel.textContent = t('connection.tcode.cutoffMax');
      cMaxLabel.className = 'connection-panel__tcode-range-label';
      const cMaxSlider = document.createElement('input');
      cMaxSlider.type = 'range';
      cMaxSlider.min = '1';
      cMaxSlider.max = '100';
      cMaxSlider.value = String(cutMax);
      cMaxSlider.className = 'connection-panel__safety-slider';
      if (!enabled) cMaxSlider.disabled = true;

      const cReadout = document.createElement('span');
      cReadout.className = 'connection-panel__safety-value';
      cReadout.textContent = `${cutMin}-${cutMax}%`;

      const commitCutoff = () => {
        let mn = parseInt(cMinSlider.value, 10);
        let mx = parseInt(cMaxSlider.value, 10);
        if (mn >= mx) {  // prevent collapsed window
          if (document.activeElement === cMinSlider) { mn = mx - 1; cMinSlider.value = String(mn); }
          else { mx = mn + 1; cMaxSlider.value = String(mx); }
        }
        cReadout.textContent = `${mn}-${mx}%`;
        if (this.tcodeSync) this.tcodeSync.setAxisCutoff(tcode, mn, mx);
        this._saveTCodeAxis(tcode, { cutoffMin: mn, cutoffMax: mx });
      };
      cMinSlider.addEventListener('input', commitCutoff);
      cMaxSlider.addEventListener('input', commitCutoff);
      cMinSlider.addEventListener('change', () => this._restTCodeAxis(tcode));
      cMaxSlider.addEventListener('change', () => this._restTCodeAxis(tcode));
      // Keep cutoff sliders in lockstep with the axis enable toggle.
      toggle.addEventListener('change', () => {
        cMinSlider.disabled = !toggle.checked;
        cMaxSlider.disabled = !toggle.checked;
      });

      cutoffRow.appendChild(cMinLabel);
      cutoffRow.appendChild(cMinSlider);
      cutoffRow.appendChild(cMaxLabel);
      cutoffRow.appendChild(cMaxSlider);
      cutoffRow.appendChild(cReadout);
      row.appendChild(cutoffRow);

      // Per-axis curve and Scale (pallokala2, forum #508; 2026-12-10).
      // Curve: how this axis moves between keyframes; "Straight" (the
      // default) is as before. Scale: a position axis's motion bigger or
      // smaller around the middle, 0-400 %; the limits above still apply.
      const curveRow = document.createElement('div');
      curveRow.className = 'connection-panel__device-safety connection-panel__tcode-curve-row';
      const curveLabel = document.createElement('span');
      curveLabel.className = 'connection-panel__tcode-range-label';
      curveLabel.textContent = t('connection.tcode.curve');
      const curveSelect = document.createElement('select');
      curveSelect.className = 'connection-panel__device-select connection-panel__tcode-curve';
      curveSelect.setAttribute('aria-label', t('connection.tcode.curveAria', { axis: label }));
      for (const [value, key] of [['linear', 'connection.tcode.curveLinear'], ['pchip', 'connection.tcode.curvePchip'],
        ['makima', 'connection.tcode.curveMakima'], ['step', 'connection.tcode.curveStep']]) {
        const o = document.createElement('option');
        o.value = value;
        o.textContent = t(key);
        curveSelect.appendChild(o);
      }
      curveSelect.value = ['pchip', 'makima', 'step'].includes(cfg.curve) ? cfg.curve : 'linear';
      if (!enabled) curveSelect.disabled = true;
      curveSelect.addEventListener('change', () => {
        this.tcodeSync?.setAxisCurve?.(tcode, curveSelect.value);
        this._saveTCodeAxis(tcode, { curve: curveSelect.value === 'linear' ? null : curveSelect.value });
      });
      curveRow.appendChild(curveLabel);
      curveRow.appendChild(curveSelect);
      row.appendChild(curveRow);

      let scaleSlider = null;
      if (type !== 'vibrate') {
        const scaleRow = document.createElement('div');
        scaleRow.className = 'connection-panel__device-safety connection-panel__tcode-scale-row';
        const scaleLabel = document.createElement('span');
        scaleLabel.className = 'connection-panel__tcode-range-label';
        scaleLabel.textContent = t('connection.tcode.scale');
        scaleSlider = document.createElement('input');
        scaleSlider.type = 'range';
        scaleSlider.min = '0';
        scaleSlider.max = '400';
        scaleSlider.step = '5';
        const scale0 = Number.isFinite(cfg.scale) ? Math.max(0, Math.min(400, Math.round(cfg.scale))) : 100;
        scaleSlider.value = String(scale0);
        scaleSlider.className = 'connection-panel__safety-slider';
        scaleSlider.setAttribute('aria-label', t('connection.tcode.scaleAria', { axis: label }));
        scaleSlider.title = t('connection.tcode.scaleHint');
        if (!enabled) scaleSlider.disabled = true;
        const scaleReadout = document.createElement('span');
        scaleReadout.className = 'connection-panel__safety-value';
        scaleReadout.textContent = `${scale0}%`;
        scaleSlider.addEventListener('input', () => {
          const v = parseInt(scaleSlider.value, 10);
          scaleReadout.textContent = `${v}%`;
          this.tcodeSync?.setAxisScale?.(tcode, v);
          this._saveTCodeAxis(tcode, { scale: v === 100 ? null : v });
        });
        scaleRow.appendChild(scaleLabel);
        scaleRow.appendChild(scaleSlider);
        scaleRow.appendChild(scaleReadout);
        row.appendChild(scaleRow);
      }
      toggle.addEventListener('change', () => {
        curveSelect.disabled = !toggle.checked;
        if (scaleSlider) scaleSlider.disabled = !toggle.checked;
      });

      // Generated motion (dio_likes_jojo, EroScripts #306) — drive an axis
      // that has no script of its own. Companion axes only: L0 is the clock
      // the generated axes follow, so generating it would leave nothing to
      // follow. Defaults to Script everywhere, so nobody who doesn't go
      // looking for this ever feels it.
      if (tcode !== 'L0') {
        const mCfg = cfg.motion || {};
        const MOTION_MODES = ['link', 'random', 'pattern'];
        const mMode = MOTION_MODES.includes(mCfg.mode) ? mCfg.mode : 'script';
        const mPattern = PATTERN_TYPES.includes(mCfg.pattern) ? mCfg.pattern : DEFAULT_PATTERN;
        const mDepth = Number.isFinite(mCfg.depth) ? mCfg.depth : 100;
        const mHalf = mCfg.half === 'top' || mCfg.half === 'bottom' ? mCfg.half : 'off';
        const mSpeed = Number.isFinite(mCfg.speed) ? mCfg.speed : 1;

        const motionRow = document.createElement('div');
        motionRow.className = 'connection-panel__device-safety';

        const motionLabel = document.createElement('span');
        motionLabel.className = 'connection-panel__tcode-range-label';
        motionLabel.textContent = t('connection.tcode.motionLabel');

        const motionSelect = document.createElement('select');
        motionSelect.className = 'connection-panel__device-select';
        for (const [value, key] of [
          ['script', 'motionScript'], ['link', 'motionLink'],
          ['random', 'motionRandom'], ['pattern', 'motionPattern'],
        ]) {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = t(`connection.tcode.${key}`);
          motionSelect.appendChild(opt);
        }
        motionSelect.value = mMode;
        if (!enabled) motionSelect.disabled = true;

        motionRow.appendChild(motionLabel);
        motionRow.appendChild(motionSelect);
        row.appendChild(motionRow);

        // Shaping controls. Hidden entirely on Script — they'd be dead
        // controls, and a dead control reads as a broken one.
        const shapeRow = document.createElement('div');
        shapeRow.className = 'connection-panel__device-safety';
        shapeRow.hidden = mMode === 'script';

        const depthLabel = document.createElement('span');
        depthLabel.className = 'connection-panel__tcode-range-label';
        depthLabel.textContent = t('connection.tcode.motionDepth');
        const depthSlider = document.createElement('input');
        depthSlider.type = 'range';
        depthSlider.min = '0';
        depthSlider.max = '100';
        depthSlider.value = String(mDepth);
        depthSlider.className = 'connection-panel__safety-slider';

        const halfSelect = document.createElement('select');
        halfSelect.className = 'connection-panel__device-select';
        for (const [value, key] of [
          ['off', 'motionHalfFull'], ['top', 'motionHalfTop'], ['bottom', 'motionHalfBottom'],
        ]) {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = t(`connection.tcode.${key}`);
          halfSelect.appendChild(opt);
        }
        halfSelect.value = mHalf;

        // Waveform picker. Only meaningful in Pattern mode, so it is hidden
        // otherwise rather than left as a dead control.
        const patternSelect = document.createElement('select');
        patternSelect.className = 'connection-panel__device-select';
        for (const value of PATTERN_TYPES) {
          const opt = document.createElement('option');
          opt.value = value;
          opt.textContent = t(`connection.tcode.pattern.${value}`);
          patternSelect.appendChild(opt);
        }
        patternSelect.value = mPattern;

        const speedLabel = document.createElement('span');
        speedLabel.className = 'connection-panel__tcode-range-label';
        speedLabel.textContent = t('connection.tcode.motionSpeed');
        const speedSlider = document.createElement('input');
        speedSlider.type = 'range';
        speedSlider.min = '10';     // 0.1x — a slow wander
        speedSlider.max = '300';    // 3x
        speedSlider.step = '5';
        speedSlider.value = String(Math.round(mSpeed * 100));
        speedSlider.className = 'connection-panel__safety-slider';

        const motionReadout = document.createElement('span');
        motionReadout.className = 'connection-panel__safety-value';

        // Blend (dio_likes_jojo, EroScripts #320; MFP's MotionProviderBlend):
        // mixes the stroke into the generated motion, 0 by default so nothing
        // changes for anyone. Random and Pattern only, because Follow stroke
        // already is the stroke. FT-020: the engine and the preview had it,
        // the slider was never built, and every other change in this row
        // saved the motion without it.
        const mBlend = Number.isFinite(mCfg.blend) ? Math.min(100, Math.max(0, mCfg.blend)) : 0;
        const blendRow = document.createElement('div');
        blendRow.className = 'connection-panel__device-safety connection-panel__motion-blend-row';
        const blendLabel = document.createElement('span');
        blendLabel.className = 'connection-panel__tcode-range-label';
        blendLabel.textContent = t('connection.tcode.motionBlend');
        blendLabel.title = t('connection.tcode.motionBlendHint');
        const blendSlider = document.createElement('input');
        blendSlider.type = 'range';
        blendSlider.min = '0';
        blendSlider.max = '100';
        blendSlider.value = String(mBlend);
        blendSlider.className = 'connection-panel__safety-slider connection-panel__motion-blend';
        blendSlider.setAttribute('aria-label', t('connection.tcode.motionBlend'));
        blendSlider.title = t('connection.tcode.motionBlendHint');
        const blendReadout = document.createElement('span');
        blendReadout.className = 'connection-panel__safety-value';
        blendRow.appendChild(blendLabel);
        blendRow.appendChild(blendSlider);
        blendRow.appendChild(blendReadout);

        // Curve preview. Picking a waveform from a list of names is picking
        // blind — "sharp bounce" means nothing until you see it. Drawn from
        // the same functions the engine runs, on its own row so it has the
        // width to be readable.
        const previewRow = document.createElement('div');
        previewRow.className = 'connection-panel__motion-preview-row';
        const preview = document.createElement('canvas');
        preview.className = 'connection-panel__motion-preview';
        preview.width = 320;
        preview.height = 46;
        preview.setAttribute('role', 'img');
        previewRow.appendChild(preview);

        const drawPreview = () => {
          const ctx = preview.getContext('2d');
          if (!ctx) return;
          const mode = motionSelect.value;
          const w = preview.width;
          const h = preview.height;
          ctx.clearRect(0, 0, w, h);
          if (mode === 'script') return;

          const cfg = {
            mode,
            depth: parseInt(depthSlider.value, 10),
            half: halfSelect.value,
            pattern: patternSelect.value,
            speed: parseInt(speedSlider.value, 10) / 100,
            blend: parseInt(blendSlider.value, 10),
          };
          const values = sampleMotion(cfg, { samples: w });
          if (!values.length) return;

          const css = getComputedStyle(document.documentElement);
          const accent = css.getPropertyValue('--accent').trim() || '#4a9eff';
          const muted = css.getPropertyValue('--text-secondary').trim() || '#888';
          const pad = 4;
          const y = (v) => pad + (1 - v / 100) * (h - pad * 2);

          // Centre line, so Depth reads as "how far from rest" rather than
          // an unanchored squash.
          ctx.strokeStyle = muted;
          ctx.globalAlpha = 0.25;
          ctx.beginPath();
          ctx.moveTo(0, y(50));
          ctx.lineTo(w, y(50));
          ctx.stroke();
          ctx.globalAlpha = 1;

          ctx.strokeStyle = accent;
          ctx.lineWidth = 2;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          values.forEach((v, i) => {
            const px = (i / (values.length - 1)) * w;
            if (i === 0) ctx.moveTo(px, y(v));
            else ctx.lineTo(px, y(v));
          });
          ctx.stroke();

          preview.setAttribute('aria-label', t('connection.tcode.motionPreviewAria', {
            mode: motionSelect.selectedOptions[0]?.textContent || mode,
          }));
        };

        // Speed only means anything to the noise generator — Link takes its
        // timing from the main script's keyframes, which is the whole point.
        const paintMotion = () => {
          const mode = motionSelect.value;
          // Speed sets the noise wander rate and the waveform's cycle rate.
          // Follow stroke has no use for it: it takes its timing from the
          // script's keyframes, which is the entire point of that mode.
          const timed = mode === 'random' || mode === 'pattern';
          shapeRow.hidden = mode === 'script';
          patternSelect.hidden = mode !== 'pattern';
          speedLabel.hidden = !timed;
          speedSlider.hidden = !timed;
          motionReadout.textContent = timed
            ? `${depthSlider.value}% · ${(parseInt(speedSlider.value, 10) / 100).toFixed(2)}x`
            : `${depthSlider.value}%`;
          blendRow.hidden = !timed;
          blendReadout.textContent = `${blendSlider.value}%`;
          previewRow.hidden = mode === 'script';
          drawPreview();
        };
        paintMotion();

        const commitMotion = () => {
          const motion = motionSelect.value === 'script' ? null : {
            mode: motionSelect.value,
            depth: parseInt(depthSlider.value, 10),
            half: halfSelect.value,
            speed: parseInt(speedSlider.value, 10) / 100,
            pattern: patternSelect.value,
            // Kept in Follow stroke too (the engine ignores it there), so
            // switching back to Random or Pattern brings the user's mix back.
            blend: parseInt(blendSlider.value, 10),
          };
          paintMotion();
          if (this.tcodeSync) this.tcodeSync.setAxisMotion(tcode, motion);
          this._saveTCodeAxis(tcode, { motion });
        };
        motionSelect.addEventListener('change', commitMotion);
        patternSelect.addEventListener('change', commitMotion);
        halfSelect.addEventListener('change', commitMotion);
        depthSlider.addEventListener('input', commitMotion);
        speedSlider.addEventListener('input', commitMotion);
        blendSlider.addEventListener('input', commitMotion);

        // Keep the motion controls in lockstep with the axis enable toggle.
        toggle.addEventListener('change', () => {
          const on = toggle.checked;
          motionSelect.disabled = !on;
          depthSlider.disabled = !on;
          halfSelect.disabled = !on;
          patternSelect.disabled = !on;
          speedSlider.disabled = !on;
          blendSlider.disabled = !on;
        });
        if (!enabled) {
          depthSlider.disabled = true;
          halfSelect.disabled = true;
          patternSelect.disabled = true;
          speedSlider.disabled = true;
          blendSlider.disabled = true;
        }

        shapeRow.appendChild(depthLabel);
        shapeRow.appendChild(depthSlider);
        shapeRow.appendChild(halfSelect);
        shapeRow.appendChild(patternSelect);
        shapeRow.appendChild(speedLabel);
        shapeRow.appendChild(speedSlider);
        shapeRow.appendChild(motionReadout);
        row.appendChild(shapeRow);
        row.appendChild(blendRow);
        row.appendChild(previewRow);
      }

      list.appendChild(row);
    }
  }

  _saveTCodeAxis(tcode, cfg) {
    const all = { ...(this.settings.get('tcode.axes') || {}) };
    // MERGE, don't replace — the range/enable/invert and cutoff controls
    // each save only their own fields, so a replace would drop the other's.
    all[tcode] = { ...all[tcode], ...cfg };
    this.settings.set('tcode.axes', all);
  }

  // --- Autoblow ---

  async _onAutoblowConnect() {
    if (!this.autoblowManager) return;

    if (this.autoblowManager.connected) {
      await this.autoblowManager.disconnect();
      return;
    }

    const tokenInput = this._panel.querySelector('#ab-token-input');
    const token = tokenInput.value.trim();
    if (!token) {
      const text = this._panel.querySelector('#ab-status-text');
      if (text) text.textContent = t('connection.autoblow.errEnterToken');
      return;
    }

    this._connectFailure.autoblow = null;
    this._autoblowToken = token;   // kept out of the shown reason
    this._updateAutoblowStatus('connecting');
    this._autoblowConnecting = true;
    let success = false;
    try {
      success = await this.autoblowManager.connect(token);
    } finally {
      this._autoblowConnecting = false;
    }

    // Same as T-Code: a failed connect reports only through onError, so the
    // tab stayed on "Connecting…", then read "Not connected" with no reason
    // (FT-060). It now says why, in the tab and a toast.
    if (!success) {
      if (this._connectFailure.autoblow) {
        this._updateAutoblowStatus('error');
        showToast(this._connectFailureText('autoblow'), 'error', 6000);
      } else {
        this._updateAutoblowStatus('disconnected');
      }
    }

    if (success) {
      this.settings.set('autoblow.token', token);
    }
  }

  _updateAutoblowStatus(status) {
    this._lastStatus.autoblow = status;
    const led = this._panel.querySelector('#ab-led');
    const text = this._panel.querySelector('#ab-status-text');
    const btn = this._panel.querySelector('#ab-connect-btn');
    const infoSection = this._panel.querySelector('#ab-device-info');
    const typeEl = this._panel.querySelector('#ab-device-type');

    this._setTabLedState('autoblow', status);
    if (led) {
      led.className = 'connection-panel__led';
      if (status === 'connected') led.classList.add('connection-panel__led--connected');
      else if (status === 'connecting') led.classList.add('connection-panel__led--connecting');
    }
    if (status === 'connected') this._autoblowEverConnected = true;
    if (led && status === 'error') led.classList.add('connection-panel__led--error');
    if (text) {
      text.textContent = status === 'connected' ? t('connection.status.connected')
        : status === 'connecting' ? t('connection.status.connecting')
        : status === 'error' ? this._connectFailureText('autoblow')
        : (this._autoblowEverConnected ? t('connection.status.disconnected') : t('connection.status.notConnected'));
    }
    if (btn) {
      btn.textContent = status === 'connected' ? t('connection.btn.disconnect') : t('connection.btn.connect');
    }
    if (infoSection) {
      infoSection.hidden = status !== 'connected';
    }
    if (typeEl && this.autoblowManager?.deviceType) {
      typeEl.textContent = this.autoblowManager.isUltra ? t('connection.autoblow.deviceUltra') : t('connection.autoblow.deviceVacu2');
    }
  }

  /**
   * Why the last T-Code / Autoblow connect failed, in the current language
   * (FT-060). Worded from the raw onError message each time it is drawn, so
   * a language switch re-words it; the Autoblow token never reaches it.
   */
  _connectFailureText(device) {
    const raw = this._connectFailure?.[device];
    if (!raw) return t('connection.status.failed');
    return describeConnectFailure(device, raw, t, {
      secret: device === 'autoblow' ? this._autoblowToken : undefined,
    });
  }

  // VR Bridge UI is now in components/vr-modal.js. The panel still
  // accepts `vrBridge` in the constructor but doesn't own any UI for it.

  // --- Public API ---

  toggle() {
    if (this._visible) {
      this.hide();
    } else {
      this.show();
    }
  }

  show() {
    const wasVisible = this._visible;
    if (this._backdrop) this._backdrop.hidden = false;
    this._panel.hidden = false;
    this._visible = true;
    // This backdrop is the panel's own, not Modal's, so the panel says it
    // is up itself: the Windows caption buttons dim with the page under it
    // too (FT-100's 'modal:backdrop'; E2-08, also in v0.9.2). Once per open.
    if (!wasVisible) this._sayBackdrop(true);

    // Stash the previously-focused element so we can restore on hide.
    // Modal contract per DESIGN.md §2.5 — focus trap on Tab/Shift+Tab,
    // Escape close, focus restored on close. Outside-click close is
    // preserved (was the only dismissal path before this contract).
    this._previouslyFocused = document.activeElement;

    // Initial focus — prefer the connection-key input on the active
    // tab; fall back to the active tab button if it's hidden. The key
    // input always EXISTS (it sits on the Handy tab), so "hidden" has to be
    // checked: with the panel last on another tab, focus() on it failed
    // silently, the focus stayed on <body>, the panel's own Escape listener
    // never saw the key and keyboard.js cleared the A-B loop as it closed
    // the panel (FT-072, verify-1; also in v0.9.2).
    const shown = (el) => !!el && !el.disabled && !el.closest('[hidden]');
    const initialFocus = [
      this._panel.querySelector('#connection-key-input'),
      this._panel.querySelector('.connection-panel__tab--active'),
    ].find(shown);
    initialFocus?.focus();

    // Focus trap — Tab cycles within the panel.
    this._boundFocusTrap = (e) => {
      if (e.key !== 'Tab') return;
      const focusables = this._panel.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      const visible = Array.from(focusables).filter(el => el.offsetParent !== null);
      if (visible.length === 0) return;
      const first = visible[0];
      const last = visible[visible.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    this._panel.addEventListener('keydown', this._boundFocusTrap);

    // Escape closes — third dismissal path alongside backdrop click and
    // the X button. DESIGN.md §2.5 contract: three exit paths.
    this._boundEscapeKey = (e) => {
      if (e.key === 'Escape') {
        // A dialog opened from the panel (the Safety Cap confirm) owns
        // Escape. Modal already stops the key in a document capture
        // listener before it gets here; this is the EroScripts panel's
        // guard, so the panel steps aside even if that ever changes.
        if (document.querySelector('.modal-overlay')) return;
        e.preventDefault();
        this.hide();
      }
    };
    this._panel.addEventListener('keydown', this._boundEscapeKey);

    // Outside-click close (preserved from prior implementation).
    if (this._boundOutsideClick) {
      document.removeEventListener('click', this._boundOutsideClick, true);
    }
    this._boundOutsideClick = (e) => {
      // A dialog opened from the panel lives outside it (Modal mounts on
      // <body>). Without this its first click closed the panel and was
      // swallowed, so the Safety Cap confirm took two clicks and the panel
      // was gone afterwards (V75, EroScripts #359). Toasts are not
      // "outside" either: the X on the panel's own latency toast closed
      // the panel and left the toast.
      if (e.target.closest?.('.modal-overlay, #toast-container')) return;
      if (!this._panel.contains(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        this.hide();
      }
    };
    setTimeout(() => {
      document.addEventListener('click', this._boundOutsideClick, true);
    }, 0);
  }

  hide() {
    const wasVisible = this._visible;
    if (this._backdrop) this._backdrop.hidden = true;
    this._panel.hidden = true;
    this._visible = false;
    // A key shown for a moment is masked again: the next open, and the next
    // screenshot of it, start hidden.
    this._maskSecrets();
    // Only a panel that was open says it closed: every Esc in the player
    // calls hide() (keyboard.js), open or not.
    if (wasVisible) this._sayBackdrop(false);
    if (this._boundOutsideClick) {
      document.removeEventListener('click', this._boundOutsideClick, true);
      this._boundOutsideClick = null;
    }
    if (this._boundFocusTrap) {
      this._panel.removeEventListener('keydown', this._boundFocusTrap);
      this._boundFocusTrap = null;
    }
    if (this._boundEscapeKey) {
      this._panel.removeEventListener('keydown', this._boundEscapeKey);
      this._boundEscapeKey = null;
    }
    if (this._vibeHelpCloseHandler) {
      document.removeEventListener('click', this._vibeHelpCloseHandler);
      this._vibeHelpCloseHandler = null;
    }
    // Remove any open tooltips
    this._panel.querySelector('.connection-panel__vibe-help')?.remove();
    // Restore focus to whatever owned it before show() (Modal contract).
    if (this._previouslyFocused && typeof this._previouslyFocused.focus === 'function') {
      this._previouslyFocused.focus();
    }
    this._previouslyFocused = null;
  }

  /** 'modal:backdrop' from the Devices panel (E2-08): app.js keeps one per source. */
  _sayBackdrop(shown) {
    try { eventBus.emit('modal:backdrop', { dimmed: shown, source: 'devices' }); } catch { /* cosmetic only */ }
  }

  /**
   * Update the disabled state of vibration controls based on whether
   * a dedicated vib script is loaded (multi-axis).
   */
  updateVibControlState() {
    const hasVibScript = !!this.buttplugSync?.hasVibScript;
    const controls = this._panel.querySelectorAll('.connection-panel__vib-control');

    for (const el of controls) {
      if (el.tagName === 'SELECT') {
        el.disabled = hasVibScript;
      } else if (el.tagName === 'LABEL') {
        const cb = el.querySelector('input[type="checkbox"]');
        if (cb) cb.disabled = hasVibScript;
      }
      el.classList.toggle('connection-panel__vib-control--disabled', hasVibScript);
    }

    // Add or remove the explanation text
    const existingNote = this._panel.querySelector('.connection-panel__vib-override-note');
    if (hasVibScript && !existingNote) {
      const note = document.createElement('div');
      note.className = 'connection-panel__vib-override-note';
      note.textContent = t('connection.buttplug.vibScriptOverride');
      const deviceList = this._panel.querySelector('.connection-panel__device-list');
      if (deviceList) {
        deviceList.parentElement.appendChild(note);
      }
    } else if (!hasVibScript && existingNote) {
      existingNote.remove();
    }
  }

  // ===== Sync tab — auto-offset diagnostic + per-device offsets =====

  /**
   * Repaint the Sync tab from current latency measurements + per-device
   * offset state. Called when the tab opens and on Refresh button click.
   */
  _refreshSyncTab() {
    if (!this._panel) return;

    // 1) Latency readouts
    const jitter = this.vrBridge?.getNetworkJitterMs?.();
    const handyRtd = this.handy?.syncQuality?.avgRtd
      ?? this.handy?._syncQuality?.avgRtd
      ?? null;
    const transport = jitter != null ? classifyTransport(jitter) : null;

    const set = (id, txt) => {
      const el = this._panel.querySelector(id);
      if (el) el.textContent = txt;
    };
    set('#sync-vr-jitter', jitter != null ? `${jitter} ms` : t('connection.sync.noVrSession'));
    set('#sync-handy-rtd', handyRtd != null ? `${Math.round(handyRtd)} ms` : t('connection.sync.handyNotConnected'));
    set('#sync-vr-transport', transport ?? '—');

    // 2) Per-device offset rows
    const rowsEl = this._panel.querySelector('#sync-device-rows');
    if (!rowsEl) return;
    rowsEl.innerHTML = '';

    const ctx = this.vrBridge?.connected ? 'vr' : 'desktop';
    const vrPlayerType = this.vrBridge?._playerType || null;
    // When VR is driving playback, the VR proxy applies `vr.offset`
    // BEFORE each sync engine reads currentTime, so the per-device
    // offset stacks on top. Pass it into each row so the user sees the
    // total effective fire-time instead of only their device slider.
    // Outside VR the proxy isn't in the pipeline — pass 0 so the row
    // hides the stacking hint.
    const vrOffsetMs = this.vrBridge?.connected
      ? (this.settings.get('vr.offset') || 0)
      : 0;

    // Handy device row (only meaningful when Handy is connected via WiFi API)
    if (this.handy?.connected) {
      // computeSuggestedOffset answers in "negative = earlier" (the VR
      // proxy, Buttplug, T-Code). The Handy's own HSTP offset runs the
      // other way: a POSITIVE value fires it earlier (measured on Dave's
      // Handy 2026-11-05; the vendored v2 spec agrees). So the suggestion
      // is converted into the Handy's convention before it is shown or
      // applied; unconverted, Apply made the Handy fire LATER.
      const handySign = VIDEO_SYNC_OFFSET_DEVICE_SIGN.handy;
      const suggested = handySign * computeSuggestedOffset({
        device: 'handy', context: ctx,
        handyRtdMs: handyRtd ?? 0,
        vrJitterMs: jitter ?? 0,
        vrPlayerType,
      }) || 0;
      rowsEl.appendChild(this._buildSyncRow({
        label: t('connection.sync.deviceHandy'),
        currentMs: this.settings.get('handy.defaultOffset') || 0,
        suggestedMs: suggested,
        deviceSign: handySign,
        vrOffsetMs,
        onChange: async (v) => {
          this.settings.set('handy.defaultOffset', v);
          this.settings.set('handy.defaultOffsetSource', 'user');
          if (this.handy.connected) await this.handy.setOffset(v);
        },
        onApply: async (v) => {
          this.settings.set('handy.defaultOffset', v);
          this.settings.set('handy.defaultOffsetSource', 'user');
          if (this.handy.connected) await this.handy.setOffset(v);
          this._refreshSyncTab();
        },
      }));
    }

    // Buttplug device row (single global offset for all Intiface devices)
    if (this.buttplug?.connected) {
      const suggested = computeSuggestedOffset({
        device: 'buttplug', context: ctx,
        // No real BLE-RTT measurement yet — use the device preset as the
        // baseline component so the suggestion still moves with VR
        // jitter + display-lag changes.
        // The Sync test's measured round trip (#431) when there is one.
        // (One faster than Bluetooth can answer was Intiface's, not the toy's.)
        buttplugPingMs: Number(this.settings.get('buttplug.measuredRoundTripMs')) >= MIN_PLAUSIBLE_BLE_RTT_MS
          ? Number(this.settings.get('buttplug.measuredRoundTripMs'))
          : Math.abs(DEVICE_OFFSET_PRESETS.buttplug) * 2,
        vrJitterMs: jitter ?? 0,
        vrPlayerType,
      });
      rowsEl.appendChild(this._buildSyncRow({
        label: t('connection.sync.deviceButtplug'),
        currentMs: this.settings.get('buttplug.defaultOffset') || 0,
        suggestedMs: suggested,
        vrOffsetMs,
        onChange: (v) => {
          this.settings.set('buttplug.defaultOffset', v);
          this.settings.set('buttplug.defaultOffsetSource', 'user');
          if (this.buttplugSync) this.buttplugSync.setOffsetMs(v);
        },
        onApply: (v) => {
          this.settings.set('buttplug.defaultOffset', v);
          this.settings.set('buttplug.defaultOffsetSource', 'user');
          if (this.buttplugSync) this.buttplugSync.setOffsetMs(v);
          this._refreshSyncTab();
        },
      }));
    }

    // TCode device row
    if (this.tcodeManager?.connected) {
      const suggested = computeSuggestedOffset({
        device: 'tcode', context: ctx,
        // TCode is serial so device-side latency is negligible. Suggested
        // value is dominated by VR display lag (when in VR).
        vrJitterMs: jitter ?? 0,
        vrPlayerType,
      });
      rowsEl.appendChild(this._buildSyncRow({
        label: t('connection.sync.deviceTcode'),
        currentMs: this.settings.get('tcode.defaultOffset') || 0,
        suggestedMs: suggested,
        vrOffsetMs,
        onChange: (v) => {
          this.settings.set('tcode.defaultOffset', v);
          this.settings.set('tcode.defaultOffsetSource', 'user');
          if (this.tcodeSync) this.tcodeSync.setOffsetMs(v);
        },
        onApply: (v) => {
          this.settings.set('tcode.defaultOffset', v);
          this.settings.set('tcode.defaultOffsetSource', 'user');
          if (this.tcodeSync) this.tcodeSync.setOffsetMs(v);
          this._refreshSyncTab();
        },
      }));
    }

    if (rowsEl.children.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'connection-panel__hint';
      empty.style.cssText = 'padding:12px;text-align:center;opacity:0.6';
      empty.textContent = t('connection.sync.connectDeviceHint');
      rowsEl.appendChild(empty);
    }

    this._refreshVideoSyncOffsetRow();

    // Wire the Refresh button (idempotent — replaceWith strips old listeners)
    const refreshBtn = this._panel.querySelector('#sync-refresh-btn');
    if (refreshBtn && !refreshBtn._wired) {
      refreshBtn._wired = true;
      refreshBtn.addEventListener('click', async () => {
        const originalText = refreshBtn.textContent;
        refreshBtn.disabled = true;
        refreshBtn.textContent = t('connection.btn.refreshing');
        try {
          // Re-measure Handy RTD; the SDK's measurement cycle returns a
          // refreshed avgRtd. Rest is read fresh on every paint.
          if (this.handy?.connected && this.handy.syncTime) {
            await this.handy.syncTime(10);
          }
          this._refreshSyncTab();
          showToast(t('connection.sync.latencyRefreshed'), 'info', 2000);
        } catch (err) {
          showToast(t('connection.sync.refreshFailed', { error: err?.message || 'unknown error' }), 'error', 4000);
        } finally {
          refreshBtn.textContent = originalText;
          refreshBtn.disabled = false;
        }
      });
    }
  }

  /**
   * The Sync tab's "This video" row (#380): built on first use, then only
   * re-read, so a − / + press never rebuilds the device rows. Hidden with
   * its section while no library video is loaded. No device needs to be
   * connected: the delta is saved now and applies when one is.
   */
  _refreshVideoSyncOffsetRow() {
    const section = this._panel?.querySelector('#sync-video-offset-section');
    if (!section || !this.getVideoSyncOffset) return;
    if (!this._videoSyncOffsetRow) {
      this._videoSyncOffsetRow = createVideoSyncOffsetRow({
        getState: () => this.getVideoSyncOffset?.() || null,
        onChange: (ms) => this.onVideoSyncOffsetChange?.(ms),
      });
      section.appendChild(this._videoSyncOffsetRow.el);
    }
    this._videoSyncOffsetRow.refresh();
    section.hidden = this._videoSyncOffsetRow.el.hidden;
  }

  /**
   * Build one device's offset control row: label, current value, suggested
   * value with Apply button, and the slider for live tuning. Centralised
   * so adding a new device type is just one more call site.
   */
  _buildSyncRow({ label, currentMs, suggestedMs, onChange, onApply, vrOffsetMs, deviceSign = 1 }) {
    const row = document.createElement('div');
    row.className = 'connection-panel__section';
    row.style.cssText = 'padding:10px;border:1px solid rgba(255,255,255,0.08);border-radius:6px;margin-bottom:8px';

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px';
    const labelEl = document.createElement('span');
    labelEl.style.cssText = 'font-size:12px;font-weight:600';
    labelEl.textContent = label;
    const valEl = document.createElement('span');
    valEl.style.cssText = 'font-size:11px;opacity:0.7';
    valEl.textContent = `${currentMs} ms`;
    head.appendChild(labelEl);
    head.appendChild(valEl);
    row.appendChild(head);

    // "Total effective" hint — only when VR is driving playback. The VR
    // proxy offset and the per-device offset stack additively, which is
    // correct per the auto-offset formula but easy to miss when tuning.
    // Surface the stacked total so users don't double-compensate.
    const fmt = (ms) => (ms >= 0 ? `+${ms}` : `${ms}`);
    let totalEl = null;
    // The playing video's own delta (#380) stacks on top too; it is named in
    // the line only when it is not 0, so without one the line is as before.
    // The line counts in "negative = earlier" for every term, so a device
    // whose own offset runs the other way (the Handy, deviceSign -1) is
    // converted first: a Handy at +50 fires 50 ms early and shows as -50.
    const writeTotal = (deviceMs) => {
      if (!totalEl) return;
      const videoMs = Number(this.getVideoSyncOffset?.()?.ms) || 0;
      const devEarlyMs = deviceSign * deviceMs || 0;
      const total = devEarlyMs + vrOffsetMs + videoMs;
      totalEl.textContent = videoMs
        ? t('connection.sync.vrModeTotalVideo', { device: fmt(devEarlyMs), vr: fmt(vrOffsetMs), thisVideo: fmt(videoMs), total: fmt(total) })
        : t('connection.sync.vrModeTotal', { device: fmt(devEarlyMs), vr: fmt(vrOffsetMs), total: fmt(total) });
    };
    if (Number.isFinite(vrOffsetMs) && vrOffsetMs !== 0) {
      totalEl = document.createElement('div');
      totalEl.className = 'connection-panel__sync-row-total';
      totalEl.style.cssText = 'font-size:11px;opacity:0.6;margin-bottom:6px';
      writeTotal(currentMs);
      row.appendChild(totalEl);
    }

    // Suggested + Apply
    const sugRow = document.createElement('div');
    sugRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:11px';
    const sugTxt = document.createElement('span');
    sugTxt.style.opacity = '0.7';
    sugTxt.textContent = t('connection.sync.suggested', { ms: suggestedMs });
    const applyBtn = document.createElement('button');
    applyBtn.className = 'connection-panel__action connection-panel__action--utility';
    applyBtn.textContent = t('connection.btn.apply');
    applyBtn.disabled = currentMs === suggestedMs;
    applyBtn.addEventListener('click', () => onApply(suggestedMs));
    sugRow.appendChild(sugTxt);
    sugRow.appendChild(applyBtn);
    row.appendChild(sugRow);

    // Slider
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '-1000'; slider.max = '1000'; slider.step = '10';
    slider.value = String(currentMs);
    slider.style.width = '100%';
    slider.addEventListener('input', () => {
      const v = parseInt(slider.value, 10) || 0;
      valEl.textContent = `${v} ms`;
      writeTotal(v);
    });
    slider.addEventListener('change', () => {
      const v = parseInt(slider.value, 10) || 0;
      onChange(v);
      // Also disable Apply when slider matches suggested.
      applyBtn.disabled = v === suggestedMs;
    });
    row.appendChild(slider);
    // A "This video" press re-reads the total without rebuilding the row.
    row._refreshSyncTotal = () => writeTotal(parseInt(slider.value, 10) || 0);

    return row;
  }
}

/** Escape HTML special characters. */
function _esc(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
