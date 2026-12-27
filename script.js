// Firebase Modular JS SDK v13.5.1
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getDatabase,
  ref,
  set,
  push,
  onValue,
  query,
  limitToLast,
  remove,
  onDisconnect
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";

// =========================================================
// 1. FIREBASE CONFIG (paste your existing config here)
// =========================================================
const firebaseConfig = {
  apiKey: "AIzaSyBPAZntjmaoJCKkohomTusYNjdNYgGIWG0",
  authDomain: "stream4two-1b514.firebaseapp.com",
  databaseURL: "https://stream4two-1b514-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "stream4two-1b514",
  storageBucket: "stream4two-1b514.firebasestorage.app",
  messagingSenderId: "85607245790",
  appId: "1:85607245790:web:fb07fccf224060f2179f4f"
};

const app = initializeApp(firebaseConfig);
const db = getDatabase(app);

const mediaRef = ref(db, "media");
const playbackRef = ref(db, "playback");
const heartbeatRef = ref(db, "heartbeat");
const bufferingRef = ref(db, "buffering");
const presenceRef = ref(db, "presence");
const subtitlesRef = ref(db, "subtitles");
const ccRef = ref(db, "cc");
const chatRef = ref(db, "chat");

// =========================================================
// 2. DOM REFERENCES & STATE
// =========================================================
const ALLOWED_USERS = ["Pratishtha", "Abhi"];

const userModal = document.getElementById("user-modal");
const pickPratishthaBtn = document.getElementById("pick-pratishtha");
const pickAbhiBtn = document.getElementById("pick-abhi");
const userPill = document.getElementById("user-pill");
const userPillName = document.getElementById("user-pill-name");

const syncDot = document.getElementById("sync-dot");
const syncStatus = document.getElementById("sync-status");
const ccBtn = document.getElementById("cc-btn");
const resyncBtn = document.getElementById("resync-btn");
const setupBtn = document.getElementById("setup-btn");
const chatToggleBtn = document.getElementById("chat-toggle-btn");

const setupDrawer = document.getElementById("setup-drawer");
const urlInput = document.getElementById("url-input");
const loadUrlBtn = document.getElementById("load-url-btn");
const clearUrlBtn = document.getElementById("clear-url-btn");
const srtInput = document.getElementById("srt-input");
const subStatus = document.getElementById("sub-status");
const clearSubBtn = document.getElementById("clear-sub-btn");

const workspace = document.getElementById("workspace");
const video = document.getElementById("video");
const playerWrap = document.getElementById("player-wrap");
const subStage = document.getElementById("sub-stage");
const subCueBox = document.getElementById("sub-cue-box");
const playerFsBtn = document.getElementById("player-fs-btn");
const fsChatZone = document.getElementById("fs-chat-zone");
const emptyState = document.getElementById("empty-state");
const emptyStateText = document.getElementById("empty-state-text");
const bufferBanner = document.getElementById("buffer-banner");
const bufferBannerText = document.getElementById("buffer-banner-text");
const unlockOverlay = document.getElementById("unlock-overlay");
const unlockOverlayText = document.getElementById("unlock-overlay-text");
const toastEl = document.getElementById("toast");

const chatPanel = document.getElementById("chat-panel");
const messagesEl = document.getElementById("messages");
const newMsgBtn = document.getElementById("new-msg-btn");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const clearChatBtn = document.getElementById("clear-chat-btn");
const partnerPresence = document.getElementById("partner-presence");
const partnerPresenceText = document.getElementById("partner-presence-text");

// Keep audio pitch natural during subtle 0.90x-1.10x drift catch-up
video.preservesPitch = true;
video.webkitPreservesPitch = true;
// Prevent right-click / long-press "Save video as" menu
video.addEventListener("contextmenu", (e) => e.preventDefault());

const clientId = Math.random().toString(36).slice(2, 10);
const makeActionId = () => `${clientId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

let currentUser = localStorage.getItem("movieRoomUser");
let serverOffset = 0;
let currentMediaUrl = "";

// Sync & buffering state
let latestPlayback = null;
let latestHeartbeat = null;
let lastAppliedActionId = null;
let bufferingMap = {};
let isSelfBuffering = false;
let pausedForPartnerBuffer = false;
let bufferReportTimer = null;
let bufferKeepaliveTimer = null;
let myBufferRef = null;

// Presence tracking state
let isDbConnected = false;
let hasConnectedOnce = false;
let hasInitialPresenceSync = false;
let hasServerOffset = false;
let presenceMap = {};
let myPresenceRef = null;
let presenceHeartbeatTimer = null;
let presenceSeq = 0;
let lastKnownPartnerOnline = false;

// Separate suppression windows so remote play never blocks a real user pause
let ignorePlayUntil = 0;
let ignorePauseUntil = 0;
let ignoreSeekUntil = 0;
let lastLocalCommandAt = 0;
let lastAutoSeekAt = 0;
let selfBufferStartedAt = 0;

// Subtitles & chat state
let ccEnabled = true;
let hasInitialCcSync = false;
let parsedCues = [];
let lastRenderedCueKey = "";
let cueRafId = null;
let fsHideTimer = null;
let cachedMessages = [];
let currentTopBarHeight = 0;
let hasInitialChatSync = false;
const seenMessageKeys = new Set();

const isAbhi = () => currentUser === "Abhi";

// Keep laptop & Android timestamps aligned via Firebase server offset
onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
  serverOffset = snap.val() || 0;
  hasServerOffset = true;

  // Refresh presence once true server offset arrives so clock skew can't mark a live tab stale
  if (isDbConnected && ALLOWED_USERS.includes(currentUser) && isTabForeground()) {
    syncOwnPresence();
  }
  reconcilePartnerPresence(false);
});
const nowServer = () => Date.now() + serverOffset;

// =========================================================
// 3. USER IDENTITY ("Pratishtha" OR "Abhi")
// =========================================================
function updateRoleVisibility() {
  const abhi = isAbhi();
  setupBtn.classList.toggle("hidden", !abhi);

  // Keep the same default empty-state prompt for both profiles
  emptyStateText.textContent = "Paste a Tigris URL in Media to start";

  if (!abhi) {
    setupDrawer.classList.add("hidden");
    setupBtn.classList.remove("active");
  } else if (!currentMediaUrl) {
    setSetupDrawerOpen(true);
  }
}

function bindBufferDisconnect(name) {
  if (myBufferRef) {
    remove(myBufferRef);
  }
  myBufferRef = ref(db, `buffering/${name}`);
  onDisconnect(myBufferRef).remove();
}

const PRESENCE_HEARTBEAT_MS = 8000; // Refresh live foreground presence every 8s
const PRESENCE_STALE_MS = 20000;    // Treat any session silent >20s as offline
const PRESENCE_PRUNE_MS = 45000;    // Auto-delete stranded ghost entries from Firebase

function getPartnerName() {
  if (currentUser === "Abhi") return "Pratishtha";
  if (currentUser === "Pratishtha") return "Abhi";
  return "";
}

// True only while this tab is actively in the foreground (not minimized or behind another tab)
const isTabForeground = () => document.visibilityState === "visible";

function isSessionFresh(info) {
  if (!info || info.online !== true || typeof info.at !== "number") return false;
  return nowServer() - info.at < PRESENCE_STALE_MS;
}

function isPartnerOnline() {
  const partner = getPartnerName();
  if (!partner) return false;
  const partnerSessions = presenceMap[partner];
  if (!partnerSessions || typeof partnerSessions !== "object") return false;
  return Object.values(partnerSessions).some(isSessionFresh);
}

function areBothOnline() {
  return (
    isDbConnected &&
    isTabForeground() &&
    ALLOWED_USERS.includes(currentUser) &&
    isPartnerOnline()
  );
}

function stopPresenceHeartbeat() {
  if (presenceHeartbeatTimer !== null) {
    clearInterval(presenceHeartbeatTimer);
    presenceHeartbeatTimer = null;
  }
}

function clearOwnPresence() {
  presenceSeq++;
  stopPresenceHeartbeat();

  // Never cancel onDisconnect() here — leaving it armed guarantees server cleanup
  // even if the tab freezes or drops Wi-Fi before remove() reaches Firebase
  const targetRef =
    myPresenceRef ||
    (ALLOWED_USERS.includes(currentUser)
      ? ref(db, `presence/${currentUser}/${clientId}`)
      : null);

  myPresenceRef = null;

  if (targetRef && isDbConnected) {
    remove(targetRef).catch(() => {});
  }
}

function syncOwnPresence() {
  // Drop offline immediately if disconnected or tab is not in the foreground
  if (!ALLOWED_USERS.includes(currentUser) || !isDbConnected || !isTabForeground()) {
    clearOwnPresence();
    return;
  }

  const nextRef = ref(db, `presence/${currentUser}/${clientId}`);

  // Remove previous profile's session if switched on this same tab
  if (myPresenceRef && myPresenceRef.toString() !== nextRef.toString()) {
    const oldRef = myPresenceRef;
    myPresenceRef = null;
    remove(oldRef).catch(() => {});
  }

  const seq = ++presenceSeq;
  stopPresenceHeartbeat();
  myPresenceRef = nextRef;

  const writePresence = () => {
    if (seq !== presenceSeq || !isDbConnected || !isTabForeground()) return;
    set(nextRef, { online: true, at: nowServer() }).catch(() => {});
  };

  onDisconnect(nextRef)
    .remove()
    .then(() => {
      if (seq !== presenceSeq || !isDbConnected || !isTabForeground()) return;
      writePresence();
      presenceHeartbeatTimer = setInterval(writePresence, PRESENCE_HEARTBEAT_MS);
    })
    .catch(() => {});
}

// Auto-clean any old stranded ghost sessions sitting in Firebase
function pruneStalePresence() {
  if (!isDbConnected || !hasServerOffset) return;
  const now = nowServer();

  ALLOWED_USERS.forEach((user) => {
    const sessions = presenceMap[user];
    if (!sessions || typeof sessions !== "object") return;

    Object.entries(sessions).forEach(([id, info]) => {
      const isStale =
        !info ||
        info.online !== true ||
        typeof info.at !== "number" ||
        now - info.at > PRESENCE_PRUNE_MS;
      if (isStale) {
        remove(ref(db, `presence/${user}/${id}`)).catch(() => {});
      }
    });
  });
}

function updatePartnerPresenceUI() {
  const partner = getPartnerName();
  if (!partner) {
    partnerPresence.classList.add("hidden");
    return;
  }

  const isOnline = isPartnerOnline();
  partnerPresence.classList.remove("hidden");
  partnerPresence.classList.toggle("online", isOnline);
  partnerPresenceText.textContent = isOnline
    ? `${partner} • Online`
    : `${partner} • Offline`;
}

// Enforce the "both online" rule: pause immediately if either user drops offline
function enforceOnlinePlaybackRule(showOfflineToast = false) {
  if (!hasInitialPresenceSync) return;

  updatePlayerBanner();
  updateStatusBar();

  if (areBothOnline()) return;

  hideUnlockOverlay();

  const wasPlayingLocally = !video.paused;
  const roomWasPlaying = Boolean(latestPlayback?.isPlaying);

  if (wasPlayingLocally) {
    programmaticPause();
  }

  // If we're still online and the partner left mid-movie, freeze shared room state
  // at the exact current frame so neither person misses anything
  if (isDbConnected && roomWasPlaying && video.src) {
    const pauseTime =
      wasPlayingLocally && video.readyState >= 1
        ? video.currentTime
        : (latestPlayback?.time ?? video.currentTime ?? 0);

    pausedForPartnerBuffer = false;
    clearSelfBuffering(false);
    pushPlayback(false, pauseTime);
  }

  if (showOfflineToast && (wasPlayingLocally || roomWasPlaying)) {
    const partner = getPartnerName();
    showToast(
      !isDbConnected
        ? "Connection lost — playback paused"
        : `${partner || "Partner"} went offline — playback paused`
    );
  }
}

function reconcilePartnerPresence(allowOfflineToast = true) {
  if (!hasInitialPresenceSync) return;

  const nowPartnerOnline = isPartnerOnline();
  const partnerJustDropped =
    allowOfflineToast && lastKnownPartnerOnline && !nowPartnerOnline;
  lastKnownPartnerOnline = nowPartnerOnline;

  updatePartnerPresenceUI();
  enforceOnlinePlaybackRule(partnerJustDropped);
}

// Re-register presence automatically on initial connect and after Wi-Fi drops
onValue(ref(db, ".info/connected"), (snap) => {
  const connected = Boolean(snap.val());
  const lostConnection = hasConnectedOnce && isDbConnected && !connected;
  isDbConnected = connected;

  if (connected) {
    hasConnectedOnce = true;
    syncOwnPresence();
    pruneStalePresence();
  } else {
    stopPresenceHeartbeat();
  }

  updatePartnerPresenceUI();
  enforceOnlinePlaybackRule(lostConnection);
});

// Watch both users' presence in real time
onValue(presenceRef, (snap) => {
  presenceMap = snap.val() || {};
  hasInitialPresenceSync = true;

  pruneStalePresence();
  reconcilePartnerPresence(true);
});

// Expire stale sessions promptly even if Firebase hasn't fired onDisconnect yet
setInterval(() => {
  reconcilePartnerPresence(true);
  pruneStalePresence();
}, 3000);

// Shift to offline immediately when switching tabs, minimizing, or closing the browser
function handleVisibilityChange() {
  syncOwnPresence();
  enforceOnlinePlaybackRule(false);
}

document.addEventListener("visibilitychange", handleVisibilityChange);
window.addEventListener("beforeunload", clearOwnPresence);
window.addEventListener("pagehide", () => {
  clearOwnPresence();
  enforceOnlinePlaybackRule(false);
});
window.addEventListener("pageshow", handleVisibilityChange);

function setCurrentUser(name) {
  if (!ALLOWED_USERS.includes(name)) return;
  clearSelfBuffering(false);

  currentUser = name;
  localStorage.setItem("movieRoomUser", name);

  userPillName.textContent = name;
  userPill.classList.toggle("is-pratishtha", name === "Pratishtha");
  userPill.classList.toggle("is-abhi", name === "Abhi");

  userModal.classList.add("hidden");
  bindBufferDisconnect(name);
  updateRoleVisibility();
  handleBufferingStateChange();
  syncOwnPresence();
  lastKnownPartnerOnline = isPartnerOnline();
  updatePartnerPresenceUI();
  enforceOnlinePlaybackRule(false);
}

if (ALLOWED_USERS.includes(currentUser)) {
  setCurrentUser(currentUser);
} else {
  userModal.classList.remove("hidden");
}

pickPratishthaBtn.addEventListener("click", () => setCurrentUser("Pratishtha"));
pickAbhiBtn.addEventListener("click", () => setCurrentUser("Abhi"));
userPill.addEventListener("click", () => userModal.classList.remove("hidden"));

// =========================================================
// 4. UI HELPERS & PANEL TOGGLES
// =========================================================
let toastTimer = null;
function hideUnlockOverlay() {
  unlockOverlay.classList.add("hidden");
}
function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 3000);
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
}

function formatClock(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function setSetupDrawerOpen(open) {
  if (!isAbhi()) return;
  setupDrawer.classList.toggle("hidden", !open);
  setupBtn.classList.toggle("active", open);
}

setupBtn.addEventListener("click", () => {
  setSetupDrawerOpen(setupDrawer.classList.contains("hidden"));
});

chatToggleBtn.addEventListener("click", () => {
  const isNowHidden = chatPanel.classList.toggle("hidden");
  workspace.classList.toggle("chat-hidden", isNowHidden);
  chatToggleBtn.classList.toggle("active", !isNowHidden);
});

// Only show the player banner for lost connection or active partner buffering
function updatePlayerBanner() {
  const partnerBuffering = getBufferingPartnerName();

  if (!isDbConnected && hasConnectedOnce && currentMediaUrl) {
    bufferBannerText.textContent = "Connection lost — paused";
    bufferBanner.classList.remove("hidden");
    return;
  }

  if (partnerBuffering && latestPlayback?.isPlaying) {
    bufferBannerText.textContent = `Waiting for ${partnerBuffering} to buffer…`;
    bufferBanner.classList.remove("hidden");
    return;
  }

  bufferBanner.classList.add("hidden");
}

function updateStatusBar() {
  if (!isDbConnected && hasConnectedOnce) {
    syncDot.classList.remove("live");
    syncDot.classList.add("buffering");
    syncStatus.textContent = "Reconnecting…";
    return;
  }

  // Default state whenever no movie link is loaded
  if (!currentMediaUrl) {
    syncDot.classList.remove("live", "buffering");
    syncStatus.textContent = "Waiting for movie";
    return;
  }

  if (
    ALLOWED_USERS.includes(currentUser) &&
    hasInitialPresenceSync &&
    !isPartnerOnline()
  ) {
    syncDot.classList.remove("live");
    syncDot.classList.add("buffering");
    syncStatus.textContent = `Waiting for ${getPartnerName()} to come online`;
    return;
  }

  const activeBuffers = getActiveBufferingUsers();

  if (activeBuffers.length > 0) {
    syncDot.classList.remove("live");
    syncDot.classList.add("buffering");
    syncStatus.textContent = `${activeBuffers.join(" & ")} buffering…`;
    return;
  }

  syncDot.classList.remove("buffering");

  if (!latestPlayback) {
    syncDot.classList.remove("live");
    syncStatus.textContent = "Movie ready";
    return;
  }

  if (!latestPlayback.isPlaying && latestPlayback.reason === "autoplay") {
    syncDot.classList.remove("live");
    syncDot.classList.add("buffering");
    syncStatus.textContent = `Waiting for ${latestPlayback.byName} to tap play`;
    return;
  }

  syncDot.classList.toggle("live", Boolean(latestPlayback.isPlaying));
  const livePos = getLiveTargetTime();
  syncStatus.textContent =
    `${latestPlayback.byName} ${latestPlayback.isPlaying ? "playing" : "paused"} • ${formatTime(livePos)}`;
}

// =========================================================
// 5. SHARED MOVIE URL SYNC (ABHI LOADS OR CLEARS, BOTH SYNC)
// =========================================================
function resetLocalVideo() {
  currentMediaUrl = "";
  latestPlayback = null;
  latestHeartbeat = null;
  lastAppliedActionId = null;
  pausedForPartnerBuffer = false;
  clearSelfBuffering(false);

  urlInput.value = "";
  programmaticPause();
  video.removeAttribute("src");
  video.load(); // Clears the last video frame from the player

  emptyState.classList.remove("hidden");
  hideUnlockOverlay(); // Ensure unlock prompt doesn't linger after clearing the link
  playerWrap.classList.remove("has-media", "fs-visible");
  renderActiveCues(); // Clear any subtitle still on screen
  updatePlayerBanner();
  updateStatusBar();
}

function loadSharedMovie() {
  if (!isAbhi()) return;
  const url = urlInput.value.trim();
  if (!url) return;

  const now = nowServer();
  remove(bufferingRef);
  remove(heartbeatRef);
  set(mediaRef, { url, updatedAt: now });
  set(playbackRef, {
    isPlaying: false,
    time: 0,
    updatedAt: now,
    by: clientId,
    byName: "Abhi",
    actionId: makeActionId()
  });

  setSetupDrawerOpen(false);
  showToast("Movie loaded for both");
}

function clearSharedMovie() {
  if (!isAbhi()) return;
  clearSelfBuffering(false);
  remove(mediaRef);
  remove(playbackRef);
  remove(heartbeatRef);
  remove(bufferingRef);
  resetLocalVideo();
  showToast("Movie link cleared");
}

loadUrlBtn.addEventListener("click", loadSharedMovie);
clearUrlBtn.addEventListener("click", clearSharedMovie);
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadSharedMovie();
});

onValue(mediaRef, (snap) => {
  const data = snap.val();
  if (!data || !data.url) {
    // Reset cleanly on both devices when Abhi clears the link
    if (currentMediaUrl || video.getAttribute("src")) {
      resetLocalVideo();
    } else {
      urlInput.value = "";
      emptyState.classList.remove("hidden");
      updatePlayerBanner();
      updateStatusBar();
    }
    if (isAbhi()) setSetupDrawerOpen(true);
    return;
  }

  emptyState.classList.add("hidden");
  playerWrap.classList.add("has-media");
  if (data.url === currentMediaUrl) return;

  currentMediaUrl = data.url;
  urlInput.value = data.url;
  video.src = data.url;
  video.load();
  hideUnlockOverlay();

  if (isAbhi()) setSetupDrawerOpen(false);
  updatePlayerBanner();
  updateStatusBar();
});

// =========================================================
// 6. CORE PLAYBACK & DRIFT-FREE SYNC ENGINE
// =========================================================
function programmaticPlay(targetTime) {
  if (!areBothOnline()) {
    programmaticPause();
    return;
  }

  ignorePlayUntil = Date.now() + 600;
  const playPromise = video.play();
  if (playPromise && typeof playPromise.then === "function") {
    playPromise
      .then(() => {
        hideUnlockOverlay();
        // Guard against a remote pause, partner buffer, or disconnect arriving mid-promise
        if (
          (latestPlayback && !latestPlayback.isPlaying) ||
          isPartnerBuffering() ||
          !areBothOnline()
        ) {
          programmaticPause();
        }
      })
      .catch((err) => {
        // Ignore AbortError caused by normal pauses/seeks; only handle browser autoplay blocks
        if (err?.name !== "NotAllowedError") return;

        const holdTime = Number.isFinite(targetTime) ? targetTime : video.currentTime;
        programmaticPause();
        if (Math.abs(video.currentTime - holdTime) > 0.35) {
          programmaticSeek(holdTime);
        }

        // Immediately pause the shared room so the other user doesn't play ahead
        if (latestPlayback?.isPlaying) {
          pushPlayback(false, holdTime, "autoplay");
        }

        unlockOverlayText.textContent = "Tap to start playback";
        unlockOverlay.classList.remove("hidden");
      });
  }
}

function programmaticPause() {
  ignorePauseUntil = Date.now() + 600;
  video.playbackRate = 1.0;
  // Call unconditionally so any in-flight play() promise is cancelled too
  video.pause();
}

function programmaticSeek(targetSeconds) {
  if (!Number.isFinite(targetSeconds)) return;
  const clamped = Math.max(0, video.duration ? Math.min(targetSeconds, video.duration - 0.1) : targetSeconds);
  ignoreSeekUntil = Date.now() + 700;
  video.currentTime = clamped;
}

// Compute the true live timestamp using the leader's fresh heartbeat when available
function getLiveTargetTime() {
  if (!latestPlayback) return video.currentTime || 0;
  if (!latestPlayback.isPlaying) return latestPlayback.time || 0;

  const now = nowServer();
  const useHeartbeat =
    latestHeartbeat &&
    latestHeartbeat.by === latestPlayback.by &&
    latestHeartbeat.at >= latestPlayback.updatedAt &&
    now - latestHeartbeat.at < 10000;

  const anchorTime = useHeartbeat ? latestHeartbeat.time : latestPlayback.time;
  const anchorAt = useHeartbeat ? latestHeartbeat.at : latestPlayback.updatedAt;
  const elapsed = Math.max(0, (now - anchorAt) / 1000);
  return anchorTime + elapsed;
}

function pushPlayback(isPlaying, customTime, reason = "") {
  if (!video.src) return;
  const now = nowServer();
  const actionId = makeActionId();
  const payload = {
    isPlaying,
    time: typeof customTime === "number" ? customTime : video.currentTime,
    updatedAt: now,
    by: clientId,
    byName: currentUser || "Abhi",
    actionId,
    reason
  };

  lastLocalCommandAt = Date.now();
  lastAppliedActionId = actionId;
  latestPlayback = payload;

  set(playbackRef, payload);

  if (isPlaying) {
    set(heartbeatRef, {
      time: payload.time,
      at: now,
      by: clientId,
      byName: payload.byName
    });
  }

  updateStatusBar();
}

// Local video controls -> broadcast to partner
video.addEventListener("play", () => {
  if (Date.now() < ignorePlayUntil) return;

  // Block playback unless both users are online
  if (!areBothOnline()) {
    programmaticPause();
    const partner = getPartnerName();
    showToast(
      !isDbConnected
        ? "You're offline — waiting to reconnect"
        : `Both must be online to play (waiting for ${partner || "partner"})`
    );
    return;
  }

  // Don't resume over a partner who is actively buffering
  if (isPartnerBuffering()) {
    programmaticPause();
    showToast(`Waiting for ${getBufferingPartnerName()} to finish buffering…`);
    return;
  }

  if (isSelfBuffering || bufferReportTimer) {
    clearSelfBuffering(false);
  }
  video.playbackRate = 1.0;
  pushPlayback(true);
});

video.addEventListener("pause", () => {
  if (Date.now() < ignorePauseUntil) return;

  // If pausing while we were buffering, cancel the buffer lock and pause both
  if (isSelfBuffering) {
    clearSelfBuffering(false);
  }

  if (!video.seeking) {
    video.playbackRate = 1.0;
    pushPlayback(false);
    return;
  }

  // Fallback for Android Chrome where pause & seek can overlap briefly
  setTimeout(() => {
    if (video.paused && !video.seeking && Date.now() >= ignorePauseUntil && latestPlayback?.isPlaying) {
      video.playbackRate = 1.0;
      pushPlayback(false);
    }
  }, 180);
});

video.addEventListener("seeked", () => {
  if (Date.now() < ignoreSeekUntil) return;
  video.playbackRate = 1.0;

  // Allow scrubbing while paused, but never start playback if partner is offline
  if (!video.paused && !areBothOnline()) {
    programmaticPause();
    pushPlayback(false);
    return;
  }

  pushPlayback(!video.paused);
});

function applyRemotePlayback(state, forceSeek) {
  if (!state || !video.src) return;

  if (!state.isPlaying) {
    // Unconditional pause + exact timestamp snap
    pausedForPartnerBuffer = false;
    clearSelfBuffering(false);
    hideUnlockOverlay();
    programmaticPause();
    if (Math.abs(video.currentTime - state.time) > 0.35 || forceSeek) {
      programmaticSeek(state.time);
    }
    if (state.reason === "autoplay") {
      showToast(`Waiting for ${state.byName || "partner"} to tap play`);
    }
    updatePlayerBanner();
    updateStatusBar();
    return;
  }

  // Refuse remote play if either user is offline
  if (!areBothOnline()) {
    pausedForPartnerBuffer = false;
    programmaticPause();
    if (Math.abs(video.currentTime - state.time) > 0.5 || forceSeek) {
      programmaticSeek(state.time);
    }
    updatePlayerBanner();
    updateStatusBar();
    return;
  }

  // Room wants to play
  const targetTime = forceSeek
    ? getLiveTargetTime()
    : state.time + Math.max(0, (nowServer() - state.updatedAt) / 1000);

  if (isPartnerBuffering()) {
    pausedForPartnerBuffer = true;
    programmaticPause();
    if (Math.abs(video.currentTime - targetTime) > 0.5 || forceSeek) {
      programmaticSeek(targetTime);
    }
    updatePlayerBanner();
    updateStatusBar();
    return;
  }

  pausedForPartnerBuffer = false;
  if (forceSeek || Math.abs(video.currentTime - targetTime) > 0.45) {
    programmaticSeek(targetTime);
  }

  video.playbackRate = 1.0;
  if (video.paused) {
    programmaticPlay(targetTime);
  }
  updatePlayerBanner();
  updateStatusBar();
}

onValue(playbackRef, (snap) => {
  const state = snap.val();
  if (!state) {
    latestPlayback = null;
    lastAppliedActionId = null;
    updatePlayerBanner();
    updateStatusBar();
    return;
  }
  latestPlayback = state;

  if (state.by === clientId || state.actionId === lastAppliedActionId) {
    updateStatusBar();
    return;
  }

  lastAppliedActionId = state.actionId;
  if (video.readyState >= 1) {
    applyRemotePlayback(state, false);
  } else {
    updateStatusBar();
  }
});

onValue(heartbeatRef, (snap) => {
  latestHeartbeat = snap.val() || null;
});

video.addEventListener("loadedmetadata", () => {
  updateSubtitleBounds();
  if (latestPlayback) {
    applyRemotePlayback(latestPlayback, true);
  }
  updateCaptionVisibility();
});

resyncBtn.addEventListener("click", () => {
  if (!latestPlayback || !video.src) return showToast("Nothing to sync yet");
  video.playbackRate = 1.0;
  applyRemotePlayback(latestPlayback, true);
  showToast("Synced to live timestamp");
});

unlockOverlay.addEventListener("click", () => {
  hideUnlockOverlay();
  if (!video.src) return;

  if (!areBothOnline()) {
    showToast(`Both must be online to play (waiting for ${getPartnerName() || "partner"})`);
    return;
  }
  if (isPartnerBuffering()) {
    showToast(`Waiting for ${getBufferingPartnerName()} to finish buffering…`);
    return;
  }

  const startTime = latestPlayback ? latestPlayback.time : video.currentTime;
  if (Math.abs(video.currentTime - startTime) > 0.35) {
    programmaticSeek(startTime);
  }

  // Runs inside a real tap gesture -> unlocks audio and triggers the normal "play" sync for both
  video.playbackRate = 1.0;
  video.play().catch(() => {});
});

// =========================================================
// 7. LEADER HEARTBEAT (2s) + CONTINUOUS DRIFT CORRECTION (1s)
// =========================================================
setInterval(() => {
  if (!video.src || !latestPlayback) return;

  const isLeader = latestPlayback.by === clientId;

  // Leader publishes exact currentTime while smoothly playing
  if (
    isLeader &&
    latestPlayback.isPlaying &&
    !video.paused &&
    !video.seeking &&
    video.readyState >= 3 &&
    !isSelfBuffering &&
    !isPartnerBuffering()
  ) {
    set(heartbeatRef, {
      time: video.currentTime,
      at: nowServer(),
      by: clientId,
      byName: currentUser || latestPlayback.byName
    });
  }
}, 2000);

// Seconds of contiguous video currently buffered ahead of currentTime
function getBufferedAhead() {
  const t = video.currentTime;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= t + 0.25 && video.buffered.end(i) >= t) {
      return video.buffered.end(i) - t;
    }
  }
  return 0;
}

setInterval(() => {
  if (!video.src || !latestPlayback || video.readyState < 2) return;

  // 1) Guarantee paused room never runs away on either device
  if (!latestPlayback.isPlaying) {
    if (!video.paused && Date.now() - lastLocalCommandAt > 900) {
      programmaticPause();
    }
    if (video.playbackRate !== 1.0) video.playbackRate = 1.0;
    return;
  }

  // 1b) Guarantee playback stops if either user drops offline
  if (!areBothOnline()) {
    enforceOnlinePlaybackRule(false);
    if (video.playbackRate !== 1.0) video.playbackRate = 1.0;
    return;
  }

  // 2) Respect active buffering and check if our own 4s buffer cushion is ready
  handleBufferingStateChange();
  if (isSelfBuffering) {
    checkSelfBufferReady();
    if (video.playbackRate !== 1.0) video.playbackRate = 1.0;
    return;
  }
  if (pausedForPartnerBuffer) {
    if (video.playbackRate !== 1.0) video.playbackRate = 1.0;
    return;
  }

  // 3) Follower closes drift gently without wiping Android's mobile buffer
  const isLeader = latestPlayback.by === clientId;
  if (!isLeader && !video.paused && !video.seeking) {
    const targetTime = getLiveTargetTime();
    const diff = targetTime - video.currentTime; // >0 behind, <0 ahead
    const absDiff = Math.abs(diff);
    const bufferedAhead = getBufferedAhead();

    if (absDiff > 2.5 && Date.now() - lastAutoSeekAt > 12000) {
      // Only hard-seek on a real >2.5s gap, with a 12s cooldown
      lastAutoSeekAt = Date.now();
      video.playbackRate = 1.0;
      programmaticSeek(targetTime);
    } else if (absDiff > 0.35) {
      // Never speed up (>1x) when buffer is thin, or it drains and triggers a stall
      if (diff > 0 && bufferedAhead < 5) {
        video.playbackRate = 1.0;
      } else {
        const nudge = Math.min(0.06, absDiff * 0.08);
        video.playbackRate = diff > 0 ? 1 + nudge : 1 - nudge;
      }
    } else if (absDiff < 0.12 && video.playbackRate !== 1.0) {
      video.playbackRate = 1.0;
    }
  }

  updateStatusBar();
}, 1000);

// =========================================================
// 8. TWO-WAY BUFFERING COORDINATION (WITH MOBILE CUSHION)
// =========================================================
const BUFFER_STALE_MS = 12000;
const MIN_RESUME_BUFFER_SEC = 4; // Build 4s ahead (~880 KB) before resuming

function getActiveBufferingUsers() {
  const now = nowServer();
  return Object.entries(bufferingMap)
    .filter(([, info]) => info && now - info.at < BUFFER_STALE_MS)
    .map(([user]) => user);
}

function getBufferingPartnerName() {
  const others = getActiveBufferingUsers().filter((u) => u !== currentUser);
  return others[0] || "";
}

function isPartnerBuffering() {
  return Boolean(getBufferingPartnerName());
}

function startSelfBuffering() {
  if (!currentUser || !myBufferRef || isSelfBuffering) return;
  isSelfBuffering = true;
  selfBufferStartedAt = Date.now();

  // Hold locally while the buffer fills so Android doesn't stutter-play 0.3s at a time
  programmaticPause();

  const writeLock = () => {
    set(myBufferRef, {
      at: nowServer(),
      time: video.currentTime,
      clientId
    });
  };

  writeLock();
  clearInterval(bufferKeepaliveTimer);
  bufferKeepaliveTimer = setInterval(writeLock, 4000);
  updateStatusBar();
}

function clearSelfBuffering(shouldReanchorPlayback) {
  clearTimeout(bufferReportTimer);
  clearInterval(bufferKeepaliveTimer);
  bufferReportTimer = null;
  bufferKeepaliveTimer = null;

  const wasBuffering = isSelfBuffering;
  isSelfBuffering = false;
  selfBufferStartedAt = 0;

  if (myBufferRef) {
    remove(myBufferRef);
  }

  // Re-anchor shared playback to our exact resume frame and restart both together
  if (
    wasBuffering &&
    shouldReanchorPlayback &&
    latestPlayback?.isPlaying &&
    !isPartnerBuffering() &&
    areBothOnline()
  ) {
    pushPlayback(true, video.currentTime);
    if (video.paused) {
      programmaticPlay(video.currentTime);
    }
  }
  updateStatusBar();
}

function checkSelfBufferReady() {
  if (!isSelfBuffering || !latestPlayback?.isPlaying) return;

  const ahead = getBufferedAhead();
  const nearEnd =
    Number.isFinite(video.duration) &&
    video.duration - video.currentTime < MIN_RESUME_BUFFER_SEC + 1;
  // Safety cap so Android never stalls waiting if it caps paused prefetching
  const waitedEnough =
    Date.now() - selfBufferStartedAt > 4500 && video.readyState >= 3;

  if (ahead >= MIN_RESUME_BUFFER_SEC || video.readyState === 4 || nearEnd || waitedEnough) {
    clearSelfBuffering(true);
  }
}

// Debounce 900ms so brief decoder hiccups don't pause the partner unnecessarily
video.addEventListener("waiting", () => {
  if (!latestPlayback?.isPlaying || video.paused || pausedForPartnerBuffer) return;
  if (bufferReportTimer || isSelfBuffering) return;

  bufferReportTimer = setTimeout(() => {
    bufferReportTimer = null;
    if (
      latestPlayback?.isPlaying &&
      !video.paused &&
      !pausedForPartnerBuffer &&
      video.readyState < 3
    ) {
      startSelfBuffering();
    }
  }, 900);
});

video.addEventListener("progress", checkSelfBufferReady);
video.addEventListener("canplay", checkSelfBufferReady);
video.addEventListener("canplaythrough", checkSelfBufferReady);

video.addEventListener("playing", () => {
  hideUnlockOverlay();
  if (bufferReportTimer) {
    clearTimeout(bufferReportTimer);
    bufferReportTimer = null;
  }
  if (isSelfBuffering) {
    clearSelfBuffering(true);
  }
});

function handleBufferingStateChange() {
  const partnerName = getBufferingPartnerName();

  if (partnerName && latestPlayback?.isPlaying) {
    if (!pausedForPartnerBuffer) {
      pausedForPartnerBuffer = true;
      programmaticPause();
    }
  } else if (pausedForPartnerBuffer) {
    pausedForPartnerBuffer = false;
    if (latestPlayback?.isPlaying && video.paused && areBothOnline()) {
      programmaticPlay(getLiveTargetTime());
    }
  }

  updatePlayerBanner();
  updateStatusBar();
}

onValue(bufferingRef, (snap) => {
  bufferingMap = snap.val() || {};
  handleBufferingStateChange();
});

// =========================================================
// 9. CUSTOM NETFLIX-STYLE SUBTITLES & FULLSCREEN CONTAINER
// =========================================================
function srtToVtt(srtText) {
  const cleaned = srtText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/(\d{1,2}):(\d{2}:\d{2}),(\d{3})/g, (_, h, ms, frac) => {
      return `${h.padStart(2, "0")}:${ms}.${frac}`;
    });
  return "WEBVTT\n\n" + cleaned.trim() + "\n";
}

function parseTimestamp(ts) {
  const parts = ts.trim().replace(",", ".").split(":");
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return NaN;
}

function parseVttCues(vttText) {
  if (!vttText) return [];
  const blocks = vttText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split(/\n{2,}/);

  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trimEnd());
    const arrowIdx = lines.findIndex((l) => l.includes("-->"));
    if (arrowIdx === -1) continue;

    // Ignore trailing WebVTT layout settings after the end timestamp
    const [rawStart, rawEndPart] = lines[arrowIdx].split("-->");
    const rawEnd = (rawEndPart || "").trim().split(/\s+/)[0];
    const start = parseTimestamp(rawStart);
    const end = parseTimestamp(rawEnd);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    const text = lines
      .slice(arrowIdx + 1)
      .join("\n")
      .replace(/\{\\[^}]+\}/g, "") // Strip ASS tags like {\an8}
      .replace(/<\/?font[^>]*>/gi, "") // Strip legacy <font> wrappers
      .trim();

    if (text) {
      cues.push({ start, end, text });
    }
  }
  return cues;
}

// Safe HTML formatter preserving <i>, <b>, <u> and line breaks
function formatCueHtml(raw) {
  const escaped = raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .replace(/&lt;(\/?)(i|b|u)&gt;/gi, "<$1$2>")
    .replace(/\n/g, "<br>");
}

const MIN_TOP_BAR_FOR_TOAST_PX = 28;

// Compute the exact painted video rectangle inside object-fit: contain
function updateSubtitleBounds() {
  const rect = playerWrap.getBoundingClientRect();
  const wrapW = rect.width;
  const wrapH = rect.height;
  const vidW = video.videoWidth;
  const vidH = video.videoHeight;

  if (!wrapW || !wrapH || !vidW || !vidH) return;

  const wrapRatio = wrapW / wrapH;
  const vidRatio = vidW / vidH;

  let renderedW;
  let renderedH;

  if (vidRatio > wrapRatio) {
    // Letterboxed top & bottom (e.g., 1920x800 in 16:9)
    renderedW = wrapW;
    renderedH = wrapW / vidRatio;
  } else {
    // Pillarboxed left & right
    renderedH = wrapH;
    renderedW = wrapH * vidRatio;
  }

  const offsetX = (wrapW - renderedW) / 2;
  const offsetY = (wrapH - renderedH) / 2;

  subStage.style.left = `${offsetX}px`;
  subStage.style.top = `${offsetY}px`;
  subStage.style.width = `${renderedW}px`;
  subStage.style.height = `${renderedH}px`;

  // Scale font proportionally to actual video height so mobile & fullscreen look balanced
  const fontSize = Math.max(13, Math.min(42, renderedH * 0.054));
  subCueBox.style.fontSize = `${fontSize.toFixed(1)}px`;

  // Lock popup zone strictly inside the top black bar when one exists;
  // fall back to a compact top-right floating pill if there is no top bar (e.g. mobile landscape)
  currentTopBarHeight = offsetY;
  const hasTopBar = offsetY >= MIN_TOP_BAR_FOR_TOAST_PX;
  fsChatZone.classList.toggle("floating", !hasTopBar);
  fsChatZone.classList.toggle("compact", !hasTopBar || offsetY < 76);
  fsChatZone.style.height = hasTopBar ? `${Math.floor(offsetY)}px` : "";
}

function renderActiveCues() {
  if (!ccEnabled || parsedCues.length === 0 || !currentMediaUrl) {
    if (lastRenderedCueKey !== "") {
      lastRenderedCueKey = "";
      subCueBox.innerHTML = "";
    }
    return;
  }

  const t = video.currentTime;
  const active = parsedCues.filter((c) => t >= c.start && t <= c.end);
  const key = active.map((c) => `${c.start}-${c.end}`).join("|");

  if (key === lastRenderedCueKey) return;
  lastRenderedCueKey = key;

  subCueBox.innerHTML = "";
  active.forEach((cue) => {
    const line = document.createElement("div");
    line.className = "sub-line";
    line.innerHTML = formatCueHtml(cue.text);
    subCueBox.appendChild(line);
  });
}

// Frame-accurate cue updates while playing (avoids 250ms timeupdate lag)
function stopCueLoop() {
  if (cueRafId !== null) {
    cancelAnimationFrame(cueRafId);
    cueRafId = null;
  }
}

function startCueLoop() {
  if (cueRafId !== null) return;
  const tick = () => {
    renderActiveCues();
    if (!video.paused && ccEnabled && parsedCues.length > 0) {
      cueRafId = requestAnimationFrame(tick);
    } else {
      cueRafId = null;
    }
  };
  cueRafId = requestAnimationFrame(tick);
}

video.addEventListener("timeupdate", renderActiveCues);
video.addEventListener("seeked", renderActiveCues);
video.addEventListener("resize", updateSubtitleBounds);
video.addEventListener("playing", startCueLoop);
video.addEventListener("pause", stopCueLoop);
video.addEventListener("ended", stopCueLoop);

// Recalculate exact video area whenever layout, chat toggle, rotation, or fullscreen changes
if (typeof ResizeObserver !== "undefined") {
  new ResizeObserver(updateSubtitleBounds).observe(playerWrap);
}
window.addEventListener("resize", updateSubtitleBounds);

function updateCaptionVisibility() {
  ccBtn.classList.toggle("active", ccEnabled);
  lastRenderedCueKey = "";
  renderActiveCues();
  if (ccEnabled && !video.paused && parsedCues.length > 0) {
    startCueLoop();
  } else {
    stopCueLoop();
  }
}

function pushCcState(enabled) {
  set(ccRef, {
    enabled: Boolean(enabled),
    by: clientId,
    byName: currentUser || "Abhi",
    updatedAt: nowServer()
  });
}

function renderSubtitles(vttText, fileName) {
  parsedCues = parseVttCues(vttText);
  lastRenderedCueKey = "";

  if (!vttText || parsedCues.length === 0) {
    subStatus.textContent = "No subtitles";
    subCueBox.innerHTML = "";
    stopCueLoop();
    return;
  }

  subStatus.textContent = fileName || "Subtitles loaded";
  updateSubtitleBounds();
  updateCaptionVisibility();
}

srtInput.addEventListener("change", async (e) => {
  if (!isAbhi()) return;
  const file = e.target.files?.[0];
  if (!file) return;

  const rawText = await file.text();
  const vttText = file.name.toLowerCase().endsWith(".vtt")
    ? rawText
    : srtToVtt(rawText);

  await set(subtitlesRef, {
    vtt: vttText,
    name: file.name,
    updatedAt: nowServer()
  });

  // Turn captions on for both when a fresh subtitle file is uploaded
  ccEnabled = true;
  updateCaptionVisibility();
  pushCcState(true);

  srtInput.value = "";
  showToast(`Loaded ${file.name}`);
});

clearSubBtn.addEventListener("click", () => {
  if (!isAbhi()) return;
  remove(subtitlesRef);
  showToast("Subtitles cleared");
});

ccBtn.addEventListener("click", () => {
  ccEnabled = !ccEnabled;
  updateCaptionVisibility();
  pushCcState(ccEnabled);
});

onValue(ccRef, (snap) => {
  const data = snap.val();
  const isInitial = !hasInitialCcSync;
  hasInitialCcSync = true;

  if (!data || typeof data.enabled !== "boolean") return;

  const changed = data.enabled !== ccEnabled;
  ccEnabled = data.enabled;
  updateCaptionVisibility();

  if (!isInitial && changed && data.by !== clientId) {
    showToast(`${data.byName || "Partner"} turned subtitles ${ccEnabled ? "on" : "off"}`);
  }
});

onValue(subtitlesRef, (snap) => {
  const data = snap.val();
  renderSubtitles(data?.vtt || "", data?.name || "");
});

// ---- Container fullscreen (keeps custom subtitles locked to video in fullscreen) ----
function getFullscreenEl() {
  return document.fullscreenElement || document.webkitFullscreenElement;
}

function showFsButtonTemporarily() {
  if (!currentMediaUrl) return;
  playerWrap.classList.add("fs-visible");
  clearTimeout(fsHideTimer);
  fsHideTimer = setTimeout(() => {
    playerWrap.classList.remove("fs-visible");
  }, 2400);
}

playerWrap.addEventListener("pointermove", showFsButtonTemporarily);
playerWrap.addEventListener("touchstart", showFsButtonTemporarily, { passive: true });

async function toggleFullscreen() {
  if (!currentMediaUrl) return;
  try {
    if (getFullscreenEl()) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (exit) await exit.call(document);
    } else {
      const enter = playerWrap.requestFullscreen || playerWrap.webkitRequestFullscreen;
      if (enter) {
        await enter.call(playerWrap);
        // Auto-rotate to landscape on Android phones when entering fullscreen
        if (screen.orientation?.lock) {
          screen.orientation.lock("landscape").catch(() => {});
        }
      }
    }
  } catch {
    // Ignore if fullscreen is unavailable on the device
  }
}

playerFsBtn.addEventListener("click", toggleFullscreen);

// Route double-click on video to #player-wrap fullscreen so subtitles & chat popups stay visible
video.addEventListener("dblclick", (e) => {
  e.preventDefault();
  toggleFullscreen();
});

// Recalculate bar bounds after mobile orientation finishes rotating
if (screen.orientation?.addEventListener) {
  screen.orientation.addEventListener("change", () => {
    updateSubtitleBounds();
    setTimeout(updateSubtitleBounds, 200);
  });
}

// Press "F" on laptop (outside text inputs) to toggle fullscreen
document.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return;
  if (e.key === "f" || e.key === "F") {
    e.preventDefault();
    toggleFullscreen();
  }
});

function handleFullscreenChange() {
  const isFs = Boolean(getFullscreenEl());
  playerWrap.classList.toggle("is-fullscreen", isFs);
  if (!isFs) {
    clearFullscreenChatToasts();
  }
  if (!isFs && screen.orientation?.unlock) {
    try {
      screen.orientation.unlock();
    } catch {
      // Ignore if orientation wasn't locked
    }
  }
  updateSubtitleBounds();
  requestAnimationFrame(updateSubtitleBounds);
  // Extra pass for Android Chrome finishing landscape rotation
  setTimeout(updateSubtitleBounds, 180);
}

document.addEventListener("fullscreenchange", handleFullscreenChange);
document.addEventListener("webkitfullscreenchange", handleFullscreenChange);

// =========================================================
// 10. DISCORD-STYLE SINGLE-SIDED LIVE CHAT
// =========================================================
const GROUP_WINDOW_MS = 5 * 60 * 1000; // Group consecutive messages within 5 min

function isNearBottom() {
  return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 64;
}

function scrollToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
  newMsgBtn.classList.add("hidden");
}

messagesEl.addEventListener("scroll", () => {
  if (isNearBottom()) {
    newMsgBtn.classList.add("hidden");
  }
});

newMsgBtn.addEventListener("click", scrollToBottom);

function renderMessages(shouldNotifyIfScrolledUp) {
  const stickToBottom = isNearBottom();
  const prevCount = messagesEl.childElementCount;

  messagesEl.innerHTML = "";

  let prevSender = null;
  let prevTime = 0;

  cachedMessages.forEach((m) => {
    const senderName = ALLOWED_USERS.includes(m.name) ? m.name : "Abhi";
    const msgTime = m.at || 0;
    const isGrouped =
      senderName === prevSender &&
      msgTime - prevTime < GROUP_WINDOW_MS;

    prevSender = senderName;
    prevTime = msgTime;

    const row = document.createElement("div");
    row.className = [
      "msg-row",
      senderName === "Pratishtha" ? "from-pratishtha" : "from-abhi",
      isGrouped ? "grouped" : "group-start"
    ].join(" ");

    const gutter = document.createElement("div");
    gutter.className = "msg-gutter";

    if (isGrouped) {
      const miniTime = document.createElement("span");
      miniTime.className = "msg-mini-time";
      miniTime.textContent = formatClock(msgTime);
      gutter.appendChild(miniTime);
    } else {
      const avatar = document.createElement("div");
      avatar.className = "msg-avatar";
      avatar.textContent = senderName.charAt(0);
      gutter.appendChild(avatar);
    }

    const content = document.createElement("div");
    content.className = "msg-content";

    if (!isGrouped) {
      const header = document.createElement("div");
      header.className = "msg-header";

      const senderEl = document.createElement("span");
      senderEl.className = "msg-sender";
      senderEl.textContent = senderName;

      const timeEl = document.createElement("span");
      timeEl.className = "msg-time";
      timeEl.textContent = formatClock(msgTime);

      header.append(senderEl, timeEl);
      content.appendChild(header);
    }

    const body = document.createElement("div");
    body.className = "msg-body";
    body.textContent = m.text || "";

    content.appendChild(body);
    row.append(gutter, content);
    messagesEl.appendChild(row);
  });

  if (stickToBottom) {
    scrollToBottom();
  } else if (shouldNotifyIfScrolledUp && cachedMessages.length > prevCount) {
    newMsgBtn.classList.remove("hidden");
  }
}

chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!ALLOWED_USERS.includes(currentUser)) {
    userModal.classList.remove("hidden");
    return;
  }

  const text = chatInput.value.trim();
  if (!text) return;

  push(chatRef, {
    name: currentUser,
    text,
    at: nowServer()
  });

  chatInput.value = "";
  scrollToBottom();
});

clearChatBtn.addEventListener("click", () => {
  if (confirm("Clear all chat messages for both of you?")) {
    remove(chatRef);
  }
});

const FS_TOAST_DURATION_MS = 5000;

function clearFullscreenChatToasts() {
  fsChatZone.innerHTML = "";
}

function showFullscreenChatToast(m) {
  const isFullscreen =
    Boolean(getFullscreenEl()) || playerWrap.classList.contains("is-fullscreen");
  if (!isFullscreen) return;

  // Always measure live bounds right before rendering so stale sizes never hide a toast
  updateSubtitleBounds();

  const senderName = ALLOWED_USERS.includes(m.name) ? m.name : "Abhi";
  if (senderName === currentUser) return; // Don't pop up your own messages

  // Only stack 2 toasts if the top black bar has enough room without clipping
  const maxToasts = currentTopBarHeight >= 115 ? 2 : 1;
  while (fsChatZone.children.length >= maxToasts) {
    fsChatZone.firstElementChild.remove();
  }

  const toast = document.createElement("div");
  toast.className = [
    "fs-chat-toast",
    senderName === "Pratishtha" ? "from-pratishtha" : "from-abhi"
  ].join(" ");

  const textWrap = document.createElement("div");
  textWrap.className = "fs-chat-toast-text";

  const senderEl = document.createElement("span");
  senderEl.className = "fs-chat-toast-sender";
  senderEl.textContent = senderName;

  const bodyEl = document.createElement("span");
  bodyEl.className = "fs-chat-toast-body";
  bodyEl.textContent = m.text || "";

  textWrap.append(senderEl, bodyEl);
  toast.appendChild(textWrap);
  fsChatZone.appendChild(toast);

  // Fade out and clean up after 5 seconds
  setTimeout(() => {
    if (!toast.isConnected) return;
    toast.classList.add("hiding");
    setTimeout(() => toast.remove(), 240);
  }, FS_TOAST_DURATION_MS);
}

onValue(query(chatRef, limitToLast(150)), (snap) => {
  const next = [];
  const newlyArrived = [];

  snap.forEach((child) => {
    const val = child.val();
    if (!val) return;
    next.push(val);

    if (!seenMessageKeys.has(child.key)) {
      seenMessageKeys.add(child.key);
      if (hasInitialChatSync) {
        newlyArrived.push(val);
      }
    }
  });

  if (next.length === 0) {
    seenMessageKeys.clear();
    clearFullscreenChatToasts();
  }

  const hadMessages = cachedMessages.length > 0;
  hasInitialChatSync = true;
  cachedMessages = next;
  renderMessages(hadMessages);

  // Show only the latest newly received messages in fullscreen
  newlyArrived.slice(-2).forEach(showFullscreenChatToast);
});
