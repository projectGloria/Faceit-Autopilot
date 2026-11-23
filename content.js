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
  // Matchroom server connect link once map selection finishes.
  connectLink: 'a[href^="steam://"]',
};

const READY_RE = /match ready|match bereit|match prêt|partida lista|partida pronta|rozgrywka gotowa|матч найден|maç hazır/i;
const CONNECT_BTN_RE = /^(connect(\s+to\s+server)?|verbinden|se connecter|conectar|połącz|подключиться|bağlan)$/i;
const COPY_BTN_RE = /^(copy(\s+ip)?|kopieren|copier|copiar|kopiuj|копировать|kopyala)$/i;
const CONNECT_CMD_RE = /\bconnect\s+[\w.-]+:\d+(?:\s*;\s*password\s+\S+)?/i;
const TIMER_EXACT_RE = /^(\d{1,2}):([0-5]\d)$/;
const TIMER_RE = /\b(\d{1,2}):([0-5]\d)\b/;

let cfg = { ...FA_DEFAULTS };
let pending = null; // { el, timer, toast }

faLoad().then((c) => { cfg = c; scan(); });
chrome.storage.onChanged.addListener((ch) => {
  for (const k in ch) cfg[k] = ch[k].newValue;
  scan();
});

// ---------- toast with cancel ----------
function toast(text, seconds, onCancel) {
  const el = document.createElement("div");
  el.style.cssText =
    "position:fixed;right:20px;bottom:20px;z-index:2147483647;background:#1f1f22;color:#fff;" +
    "border-left:4px solid #ff5500;padding:12px 16px;border-radius:6px;font:14px system-ui,sans-serif;" +
    "box-shadow:0 6px 20px rgba(0,0,0,.4);display:flex;gap:12px;align-items:center";
  const label = document.createElement("span");
  const btn = document.createElement("button");
  btn.textContent = "Cancel";
  btn.style.cssText = "background:#ff5500;border:0;color:#fff;padding:4px 10px;border-radius:4px;cursor:pointer";
  el.append(label, btn);
  document.body.append(el);
  let left = seconds;
  const render = () => (label.textContent = `${text} in ${left}s`);
  render();
  const tick = setInterval(() => { left = Math.max(0, left - 1); render(); }, 1000);
  btn.onclick = () => { onCancel(); close(); };
  function close() { clearInterval(tick); el.remove(); }
  return { close };
}

// Brief non-blocking notification toast (e.g., clipboard copy confirmation).
let noticeEl = null, noticeTimer = null;
function notice(text, ms = 3500) {
  clearTimeout(noticeTimer);
  noticeEl?.remove();
  const el = document.createElement("div");
  el.style.cssText =
    "position:fixed;right:20px;bottom:72px;z-index:2147483647;background:#1f1f22;color:#fff;" +
    "border-left:4px solid #ff5500;padding:10px 14px;border-radius:6px;font:13px system-ui,sans-serif;" +
    "box-shadow:0 6px 20px rgba(0,0,0,.4)";
  el.textContent = text;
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

// ---------- server connect: auto-copy & <1:00 auto-connect ----------
const copiedRooms = new Set();    // rooms whose connect link we already copied
const connectedRooms = new Set(); // rooms where auto-connect already fired or was cancelled
let pendingCopy = null;           // { roomKey, text } waiting for tab focus if clipboard blocked

function roomId() {
  const m = location.pathname.match(/\/room\/([^/?#]+)/);
  return m ? m[1] : null;
}

function parseSteamConnect(href) {
  if (!href) return null;
  let decoded = href;
  try { decoded = decodeURIComponent(href); } catch { /* use raw href */ }
  const direct = decoded.match(/steam:\/\/connect\/([^\s?#]+)/i);
  if (direct) return `connect ${direct[1]}`;
  const rungame = decoded.match(/\+connect\s+([^\s&]+)/i);
  if (rungame) return `connect ${rungame[1]}`;
  return null;
}

function findConnectInfo() {
  if (!roomId()) return null;

  // 1. Prefer the direct steam:// link (most reliable in FACEIT matchrooms).
  let connectBtn = [...document.querySelectorAll(SEL.connectLink)]
    .find((el) => el.offsetParent !== null && !el.disabled);

  // 2. Fallback: visible "Connect" / "Connect to server" button outside nav/sidebar.
  if (!connectBtn) {
    connectBtn = [...document.querySelectorAll('button, a[role="button"]')]
      .find((el) =>
        el.offsetParent !== null &&
        !el.disabled &&
        !el.closest("nav, aside") &&
        CONNECT_BTN_RE.test(el.textContent.trim())
      ) || null;
  }

  let connectText = null;
  let copyBtn = null;

  // Search nearby ancestors of connectBtn for a "connect ip:port" string or Copy button.
  if (connectBtn) {
    let box = connectBtn.parentElement;
    for (let depth = 0; box && box !== document.body && depth < 5; depth++, box = box.parentElement) {
      if (!connectText) {
        const m = box.textContent?.match(CONNECT_CMD_RE);
        if (m) connectText = m[0].trim();
        else {
          for (const inp of box.querySelectorAll("input, textarea")) {
            const im = inp.value?.match(CONNECT_CMD_RE);
            if (im) { connectText = im[0].trim(); break; }
          }
        }
      }
      if (!copyBtn) {
        copyBtn = [...box.querySelectorAll("button")].find((b) => {
          if (b === connectBtn || b.disabled || b.offsetParent === null) return false;
          const lbl = `${b.textContent.trim()} ${b.getAttribute("aria-label") || ""} ${b.title || ""}`;
          return COPY_BTN_RE.test(b.textContent.trim()) || /\bcopy\b/i.test(lbl);
        }) || null;
      }
      if (connectText && copyBtn) break;
    }
    if (!connectText && connectBtn.matches(SEL.connectLink)) {
      connectText = parseSteamConnect(connectBtn.href) || connectBtn.href;
    }
  } else {
    // Even before/without a connect button, check if a connect command is already shown.
    const main = document.querySelector("main") || document.body;
    const m = main.textContent?.match(CONNECT_CMD_RE);
    if (m) connectText = m[0].trim();
  }

  if (!connectBtn && !connectText) return null;
  return { connectBtn, connectText, copyBtn };
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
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
    copiedRooms.add(item.roomKey);
    notice("Copied connect link to clipboard");
  }
}
window.addEventListener("focus", flushPendingCopy);
document.addEventListener("visibilitychange", () => { if (!document.hidden) flushPendingCopy(); });

function checkAutoCopy(info) {
  if (!cfg.autoCopyConnect || !info) return;
  const id = roomId();
  if (!id) return;
  const key = `${id}|${info.connectText || "btn"}`;
  if (copiedRooms.has(key)) return;

  if (info.connectText) {
    // Mark optimistically to avoid duplicate async attempts; clear on failure.
    copiedRooms.add(key);
    copyText(info.connectText).then((ok) => {
      if (ok) {
        if (pendingCopy?.roomKey === key) pendingCopy = null;
        notice("Copied connect link to clipboard");
      } else {
        copiedRooms.delete(key);
        pendingCopy = { roomKey: key, text: info.connectText };
      }
    });
  } else if (info.copyBtn) {
    copiedRooms.add(key);
    info.copyBtn.click();
    notice("Copied connect link to clipboard");
  }
}

function parseTimerFromEl(root) {
  for (const el of root.querySelectorAll("*")) {
    if (el.children.length > 0 || el.offsetParent === null) continue;
    const txt = el.textContent?.trim();
    if (!txt || txt.length > 16) continue;
    const m = txt.match(TIMER_EXACT_RE);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
  }
  for (const el of root.querySelectorAll('[class*="Timer" i], [class*="Countdown" i], [data-testid*="timer" i], time')) {
    if (el.offsetParent === null) continue;
    const m = el.textContent?.trim().match(TIMER_RE);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
  }
  return null;
}

function getConnectTimerSec(connectBtn) {
  let box = connectBtn.parentElement;
  for (let depth = 0; box && box !== document.body && depth < 6; depth++, box = box.parentElement) {
    const sec = parseTimerFromEl(box);
    if (sec !== null) return sec;
  }
  const main = document.querySelector("main") || document.body;
  for (const el of main.querySelectorAll('[class*="Timer" i], [class*="Countdown" i], [data-testid*="timer" i], time')) {
    if (el.closest("nav, aside") || el.offsetParent === null) continue;
    const m = el.textContent?.trim().match(TIMER_RE);
    if (m) return Number(m[1]) * 60 + Number(m[2]);
  }
  return null;
}

function checkAutoConnect(info) {
  if (!cfg.autoConnect || !info?.connectBtn) return false;
  const id = roomId();
  if (!id || connectedRooms.has(id)) return false;
  const btn = info.connectBtn;
  if (btn.disabled || btn.dataset.faSkip) return false;

  const sec = getConnectTimerSec(btn);
  if (sec === null || sec <= 0 || sec >= 60) return false;

  const delay = Math.min(Math.max(0, Number(cfg.connectDelay) || 0), sec);
  schedule(btn, "Pressing auto-connect", delay, {
    onFire: () => { connectedRooms.add(id); btn.dataset.faSkip = "1"; },
    onCancel: () => { connectedRooms.add(id); },
  });
  return true;
}

function scan() {
  if (!cfg.enabled) { stopCustom(true); return cancelPending(); }
  checkMatchSound();
  const connectInfo = findConnectInfo();
  checkAutoCopy(connectInfo);
  if (pending && (!pending.el.isConnected || pending.el.disabled)) cancelPending();
  if (pending) return;
  checkAccept() || checkBan() || checkAutoConnect(connectInfo);
}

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
