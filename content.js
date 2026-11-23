// FACEIT Autopilot – content script.
// FACEIT is a React SPA, so we watch DOM mutations and react when the
// "Match ready" dialog or the map veto list appears.

const SEL = {
  // Match-ready dialog: a dialog with the confirmation button container.
  readyDialog: 'div[role="dialog"]:has(div[class*="ConfirmationStyledContainer"] > button)',
  // Map veto list (map images live under /games/; server veto uses /flags/).
  vetoList: 'div[class*="Veto__Container"] div[class*="VetoList__Container"]:has(div[src*="/games/"])',
  // A map row whose ban button is clickable = it's our turn.
  vetoItem: 'div[data-testid="matchPreference"]:has(button:not([disabled]))',
  vetoName: 'div[class*="styles__MiddleSlotWrapper"] span[class*="styles__Name"]',
  // Matchroom server connect button once map selection finishes.
  connectBtn:
    'div[class*="Ready__Container"] div[class*="Option"] div[class*="SplitButton"] button[class*="SplitButton__MainButton"], ' +
    'div[class*="Ready__Container"] button[class*="OptionButton"]',
  readyContainer: 'div[class*="Ready__Container"]',
  connectLink: 'a[href^="steam://"]',
};

const READY_RE = /match ready|match bereit|match prêt|partida lista|partida pronta|rozgrywka gotowa|матч найден|maç hazır/i;
const CONNECT_BTN_RE = /^(connect(\s+(to\s+server|via\s+anti[- ]?cheat|via\s+ac|to\s+game))?|go\s+to\s+server|join\s+server|verbinden|se\s+connecter|conectar|połącz|подключиться|bağlan)$/i;
const TIMER_EXACT_RE = /^(\d{1,2}):([0-5]\d)$/;
const TIMER_RE = /\b(\d{1,2}):([0-5]\d)\b/;
const TIMER_MS_RE = /\b(\d{1,2})m\s*([0-5]?\d)s\b/i;

let cfg = { ...FA_DEFAULTS };
let pending = null; // { el, timer, toast }

faLoad().then((c) => { cfg = c; scan(); });
chrome.storage.onChanged.addListener((ch) => {
  for (const k in ch) cfg[k] = ch[k].newValue;
  scan();
});

// ---------- stylized centered countdown pop-up & info notice ----------
function ensureStyles() {
  if (document.getElementById("fa-ui-styles")) return;
  const s = document.createElement("style");
  s.id = "fa-ui-styles";
  s.textContent = `
    @keyframes faPopIn {
      from { opacity: 0; transform: translate(-50%, -50%) scale(0.94); }
      to   { opacity: 1; transform: translate(-50%, -50%) scale(1); }
    }
    @keyframes faNoticeIn {
      from { opacity: 0; transform: translateY(10px); }
      to   { opacity: 1; transform: translateY(0); }
    }
    @keyframes faBarDrain {
      from { transform: scaleX(1); }
      to   { transform: scaleX(0); }
    }
    .fa-popup {
      position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%);
      z-index: 2147483647; width: 340px; max-width: calc(100vw - 32px);
      background: linear-gradient(180deg, #1f1f24 0%, #151518 100%);
      color: #f4f4f6; border: 1px solid rgba(255, 85, 0, 0.42);
      border-radius: 14px; padding: 18px 20px 16px;
      font: 14px/1.4 system-ui, -apple-system, Segoe UI, sans-serif;
      box-shadow: 0 24px 64px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
      animation: faPopIn 160ms cubic-bezier(.2,.8,.2,1) both;
      user-select: none; box-sizing: border-box;
    }
    .fa-popup * { box-sizing: border-box; }
    .fa-head { display: flex; align-items: center; gap: 12px; }
    .fa-icon {
      width: 44px; height: 44px; border-radius: 10px; flex: none;
      box-shadow: 0 0 18px rgba(255, 85, 0, 0.28);
    }
    .fa-meta { min-width: 0; flex: 1; }
    .fa-brand {
      font-size: 10px; font-weight: 700; letter-spacing: .12em;
      text-transform: uppercase; color: #ff5500;
    }
    .fa-title {
      font-size: 15px; font-weight: 600; color: #fff; margin-top: 2px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .fa-count-wrap {
      display: flex; align-items: baseline; justify-content: center; gap: 4px;
      margin: 14px 0 12px;
    }
    .fa-count {
      font-size: 46px; font-weight: 800; line-height: 1;
      font-variant-numeric: tabular-nums; color: #ff5500;
      text-shadow: 0 0 24px rgba(255, 85, 0, 0.45);
    }
    .fa-unit { font-size: 16px; font-weight: 600; color: #9a9aa4; }
    .fa-track {
      height: 5px; width: 100%; border-radius: 99px; overflow: hidden;
      background: rgba(255, 255, 255, 0.09); margin-bottom: 14px;
    }
    .fa-bar {
      height: 100%; width: 100%; transform-origin: left center;
      background: linear-gradient(90deg, #ff5500, #ff8533);
      border-radius: 99px;
    }
    .fa-cancel {
      width: 100%; height: 36px; border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 8px; background: #2a2a30; color: #f4f4f6;
      font: 600 13px system-ui, -apple-system, sans-serif; cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease, transform 120ms ease;
    }
    .fa-cancel:hover { background: #ff5500; border-color: #ff5500; color: #fff; }
    .fa-cancel:active { transform: scale(0.98); }
    .fa-cancel:focus-visible { outline: 2px solid #ff5500; outline-offset: 2px; }
    .fa-notice {
      position: fixed; right: 20px; bottom: 20px; z-index: 2147483647;
      display: flex; align-items: center; gap: 10px;
      background: #1b1b20; color: #f4f4f6;
      border: 1px solid rgba(255, 85, 0, 0.35); border-left: 4px solid #ff5500;
      padding: 10px 14px; border-radius: 8px;
      font: 500 13px system-ui, -apple-system, sans-serif;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
      animation: faNoticeIn 160ms ease both;
    }
    .fa-notice img { width: 20px; height: 20px; border-radius: 4px; flex: none; }
  `;
  (document.head || document.documentElement).appendChild(s);
}

function toast(text, seconds, onCancel) {
  ensureStyles();
  const el = document.createElement("div");
  el.className = "fa-popup";
  el.setAttribute("role", "status");

  const head = document.createElement("div");
  head.className = "fa-head";

  const icon = document.createElement("img");
  icon.className = "fa-icon";
  icon.src = chrome.runtime.getURL("icons/app128.png");
  icon.alt = "FACEIT Autopilot";

  const meta = document.createElement("div");
  meta.className = "fa-meta";
  const brand = document.createElement("div");
  brand.className = "fa-brand";
  brand.textContent = "FACEIT Autopilot";
  const title = document.createElement("div");
  title.className = "fa-title";
  title.textContent = text;
  meta.append(brand, title);
  head.append(icon, meta);

  const countWrap = document.createElement("div");
  countWrap.className = "fa-count-wrap";
  const count = document.createElement("span");
  count.className = "fa-count";
  const unit = document.createElement("span");
  unit.className = "fa-unit";
  unit.textContent = "s";
  countWrap.append(count, unit);

  const track = document.createElement("div");
  track.className = "fa-track";
  const bar = document.createElement("div");
  bar.className = "fa-bar";
  if (seconds > 0) bar.style.animation = `faBarDrain ${seconds}s linear forwards`;
  track.append(bar);

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "fa-cancel";
  btn.textContent = "Cancel";

  el.append(head, countWrap, track, btn);
  document.body.appendChild(el);

  let left = seconds;
  const render = () => { count.textContent = String(left); };
  render();
  const tick = setInterval(() => { left = Math.max(0, left - 1); render(); }, 1000);
  btn.onclick = () => { onCancel(); close(); };
  function close() { clearInterval(tick); el.remove(); }
  return { close };
}

// Brief non-blocking notification toast (e.g., clipboard copy confirmation).
let noticeEl = null, noticeTimer = null;
function notice(text, ms = 3500) {
  ensureStyles();
  clearTimeout(noticeTimer);
  noticeEl?.remove();
  const el = document.createElement("div");
  el.className = "fa-notice";
  const icon = document.createElement("img");
  icon.src = chrome.runtime.getURL("icons/app128.png");
  icon.alt = "";
  const span = document.createElement("span");
  span.textContent = text;
  el.append(icon, span);
  document.body.appendChild(el);
  noticeEl = el;
  noticeTimer = setTimeout(() => { el.remove(); if (noticeEl === el) noticeEl = null; }, ms);
}

// Schedule a click; cancel automatically if the button disappears/disables.
function schedule(button, text, delaySec, { onFire, onCancel } = {}) {
  if (pending && pending.el === button) return;
  cancelPending();
  const t = toast(text, delaySec, () => {
    button.dataset.faSkip = "1";
    onCancel?.();
    cancelPending();
  });
  const timer = setTimeout(() => {
    if (button.isConnected && !button.disabled) {
      onFire?.();
      button.click();
    }
    cancelPending();
  }, delaySec * 1000);
  pending = { el: button, timer, toast: t };
}

function cancelPending() {
  if (!pending) return;
  clearTimeout(pending.timer);
  pending.toast.close();
  pending = null;
}

// ---------- match found sound ----------
const chimed = new WeakSet(); // dialogs we already played the sound for
const playChime = () => faChime(cfg.soundVolume);

// Custom sound: loops from the moment the match is found, then fades out
// over 3.5s once the match is accepted (or the dialog goes away).
const FADE_MS = 3500;
let custom = null; // { audio, fading }

function playCustom(file) {
  stopCustom(true);
  const audio = new Audio(chrome.runtime.getURL("sounds/" + file));
  const start = Math.max(0, Number(cfg.soundStart) || 0);
  audio.volume = Math.min(1, Math.max(0, (cfg.soundVolume ?? 70) / 100));
  audio.currentTime = start;
  // Loop back to the chosen start second, not the beginning of the file.
  audio.addEventListener("ended", () => {
    if (custom?.audio !== audio) return;
    audio.currentTime = audio.duration > start ? start : 0;
    audio.play().catch(() => {});
  });
  audio.play().catch(() => {});
  custom = { audio, fading: false };
}

function stopCustom(now) {
  if (!custom) return;
  const c = custom;
  if (now) { c.audio.pause(); custom = null; return; }
  if (c.fading) return;
  c.fading = true;
  const start = c.audio.volume, t0 = performance.now();
  const step = () => {
    if (custom !== c) return;
    const k = Math.min(1, (performance.now() - t0) / FADE_MS);
    c.audio.volume = start * (1 - k);
    if (k < 1) setTimeout(step, 50);
    else { c.audio.pause(); custom = null; }
  };
  step();
}

// True while a "Match ready" dialog still waits for our accept click.
function readyDialogs() {
  return [...document.querySelectorAll(SEL.readyDialog)].filter((d) => READY_RE.test(d.textContent));
}

function checkMatchSound() {
  const dialogs = readyDialogs();
  const waiting = dialogs.some((d) => {
    const btn = d.querySelector('div[class*="ConfirmationStyledContainer"] > button');
    return btn && !btn.disabled;
  });
  if (custom && !waiting) stopCustom(false);
  if (!cfg.matchSound) stopCustom(true);
  for (const dlg of dialogs) {
    if (chimed.has(dlg) || !waiting) continue;
    chimed.add(dlg);
    if (!cfg.matchSound) continue;
    if (cfg.soundFile) playCustom(cfg.soundFile);
    else playChime();
  }
}

// ---------- features ----------
function checkAccept() {
  if (!cfg.autoAccept) return false;
  for (const dlg of document.querySelectorAll(SEL.readyDialog)) {
    if (!READY_RE.test(dlg.textContent)) continue;
    const btn = dlg.querySelector('div[class*="ConfirmationStyledContainer"] > button');
    if (btn && !btn.disabled && !btn.dataset.faSkip) {
      schedule(btn, "Accepting match", cfg.acceptDelay);
      return true;
    }
  }
  return false;
}

function checkBan() {
  if (!cfg.autoBan) return false;
  const list = document.querySelector(SEL.vetoList);
  if (!list) return false;
  const items = [...list.querySelectorAll(SEL.vetoItem)];
  if (!items.length) return false; // not our turn

  const norm = (s) => s.toLowerCase().replace(/^de_/, "").replace(/\s+/g, "").replace(/ii$/, "2");
  const byName = new Map();
  for (const it of items) {
    const name = it.querySelector(SEL.vetoName)?.textContent?.trim();
    if (name) byName.set(norm(name), { it, name });
  }
  for (const want of cfg.banList) {
    const hit = byName.get(norm(want));
    if (!hit) continue;
    const btn = hit.it.querySelector("button:not([disabled])");
    if (!btn || btn.dataset.faSkip) return false; // user cancelled this turn
    schedule(btn, `Banning ${hit.name}`, cfg.banDelay);
    return true;
  }
  return false;
}

// ---------- server connect: silent auto-copy & <1:00 auto-connect ----------
const copiedRooms = new Set();    // matchIds whose connect command we already copied
const copyingRooms = new Set();   // matchIds currently fetching server IP
const connectedRooms = new Set(); // matchIds where auto-connect already fired or was cancelled
let pendingCopy = null;           // { id, text } waiting for tab focus if clipboard blocked

function matchIdFromUrl() {
  const m = location.pathname.match(/\/room\/([^/?#]+)/);
  return m ? m[1] : null;
}

function isVisible(el) {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function normText(el) {
  return (el.textContent || "").replace(/\s+/g, " ").trim();
}

// Query across light DOM and any open shadow roots (FACEIT micro-frontends).
function queryAllDeep(selector, root = document) {
  const out = [...root.querySelectorAll(selector)];
  for (const el of root.querySelectorAll("*")) {
    if (el.shadowRoot) out.push(...queryAllDeep(selector, el.shadowRoot));
  }
  return out;
}

function findConnectButton() {
  // 1. Exact FACEIT matchroom Ready__Container SplitButton / OptionButton selector.
  let btn = queryAllDeep(SEL.connectBtn).find((el) => isVisible(el) && !el.disabled);
  if (btn) return btn;

  // 2. Fallback: direct steam:// link.
  btn = queryAllDeep(SEL.connectLink).find((el) => isVisible(el) && !el.disabled);
  if (btn) return btn;

  // 3. Fallback: visible "CONNECT TO SERVER" / "Connect" button outside nav/sidebar.
  return queryAllDeep('button, a, [role="button"]').find((el) =>
    isVisible(el) &&
    !el.disabled &&
    !el.closest("nav, aside") &&
    CONNECT_BTN_RE.test(normText(el))
  ) || null;
}

// Fetch server IP:port silently from FACEIT's same-origin match API (no UI clicking).
async function fetchConnectCommand(matchId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`https://www.faceit.com/api/match/v2/match/${encodeURIComponent(matchId)}`, {
        credentials: "include",
      });
      if (res.ok) {
        const json = await res.json();
        const srv = (json?.payload ?? json)?.clientCustom?.server;
        if (srv?.ip && srv?.port) return `connect ${srv.ip}:${srv.port}`;
      }
    } catch { /* retry below */ }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 1200));
  }
  return null;
}

function copyTextSync(text) {
  const ta = document.createElement("textarea");
  const prev = document.activeElement;
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "contain:strict;position:fixed;left:-9999px;top:0;font-size:12pt";
  const sel = document.getSelection();
  const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  document.body.append(ta);
  ta.select();
  ta.selectionStart = 0;
  ta.selectionEnd = text.length;
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  ta.remove();
  if (range && sel) { sel.removeAllRanges(); sel.addRange(range); }
  prev?.focus?.();
  return ok;
}

async function copyText(text) {
  if (copyTextSync(text)) return true;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function flushPendingCopy() {
  if (!pendingCopy) return;
  const item = pendingCopy;
  const ok = await copyText(item.text);
  if (ok && pendingCopy === item) {
    pendingCopy = null;
    copiedRooms.add(item.id);
    notice("Copied connect link to clipboard");
  }
}
window.addEventListener("focus", flushPendingCopy);
document.addEventListener("visibilitychange", () => { if (!document.hidden) flushPendingCopy(); });

function checkAutoCopy(connectBtn) {
  if (!cfg.autoCopyConnect || !connectBtn) return;
  const id = matchIdFromUrl();
  if (!id || copiedRooms.has(id) || copyingRooms.has(id)) return;

  copyingRooms.add(id);
  fetchConnectCommand(id).then(async (cmd) => {
    copyingRooms.delete(id);
    if (!cmd) return;
    const ok = await copyText(cmd);
    if (ok) {
      if (pendingCopy?.id === id) pendingCopy = null;
      copiedRooms.add(id);
      notice("Copied connect link to clipboard");
    } else {
      pendingCopy = { id, text: cmd };
    }
  });
}

function parseTimerStr(txt) {
  if (!txt) return null;
  const m = txt.match(TIMER_RE) || txt.match(TIMER_MS_RE);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function parseTimerFromEl(root) {
  let best = null;
  for (const el of root.querySelectorAll("*")) {
    if (!isVisible(el)) continue;
    const txt = normText(el);
    if (!txt || txt.length > 24) continue;
    if (TIMER_EXACT_RE.test(txt)) best = parseTimerStr(txt);
  }
  if (best !== null) return best;
  for (const el of root.querySelectorAll('[class*="Timer" i], [class*="Countdown" i], [data-testid*="timer" i], time')) {
    if (!isVisible(el)) continue;
    const sec = parseTimerStr(normText(el));
    if (sec !== null) return sec;
  }
  return null;
}

function getConnectTimerSec(connectBtn) {
  const ready = connectBtn.closest?.(SEL.readyContainer);
  if (ready) {
    const sec = parseTimerFromEl(ready);
    if (sec !== null) return sec;
  }
  let box = connectBtn.parentElement;
  for (let depth = 0; box && box !== document.body && depth < 10; depth++, box = box.parentElement) {
    const sec = parseTimerFromEl(box);
    if (sec !== null) return sec;
  }
  for (const el of queryAllDeep("*")) {
    if (el.closest?.("nav, aside") || !isVisible(el)) continue;
    const txt = normText(el);
    if (txt.length <= 8 && TIMER_EXACT_RE.test(txt)) return parseTimerStr(txt);
  }
  return null;
}

function checkAutoConnect(connectBtn) {
  if (!cfg.autoConnect || !connectBtn) return false;
  const id = matchIdFromUrl() || location.pathname;
  if (connectedRooms.has(id) || connectBtn.disabled || connectBtn.dataset.faSkip) return false;

  const sec = getConnectTimerSec(connectBtn);
  if (sec === null || sec <= 0 || sec >= 60) return false;

  const delay = Math.min(Math.max(0, Number(cfg.connectDelay) || 0), sec);
  schedule(connectBtn, "Pressing auto-connect", delay, {
    onFire: () => { connectedRooms.add(id); connectBtn.dataset.faSkip = "1"; },
    onCancel: () => { connectedRooms.add(id); },
  });
  return true;
}

function scan() {
  if (!cfg.enabled) { stopCustom(true); return cancelPending(); }
  checkMatchSound();
  const connectBtn = findConnectButton();
  checkAutoCopy(connectBtn);
  if (pending && (!pending.el.isConnected || pending.el.disabled)) cancelPending();
  if (pending) return;
  checkAccept() || checkBan() || checkAutoConnect(connectBtn);
}

// 1s fallback poll so countdown ticks inside shadow DOMs or SPA transitions are never missed.
setInterval(() => { if (cfg.enabled && !pending) scan(); }, 1000);

let queued = false;
new MutationObserver(() => {
  if (queued) return;
  queued = true;
  // setTimeout, not rAF: rAF is paused in background tabs.
  setTimeout(() => { queued = false; scan(); }, 0);
}).observe(document.documentElement, {
  childList: true,
  subtree: true,
  characterData: true,
  attributes: true,
  attributeFilter: ["disabled", "href"],
});
