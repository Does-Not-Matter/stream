// Firebase Modular JS SDK v13.5.1
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import {
  getDatabase, ref, set, push, onValue, query, limitToLast, remove
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";

// =========================================================
// 1. FIREBASE CONFIG (paste your project's config below)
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

// Clean root-level paths (no unnecessary room ID)
const mediaRef = ref(db, "media");
const playbackRef = ref(db, "playback");
const subtitlesRef = ref(db, "subtitles");
const chatRef = ref(db, "chat");

// =========================================================
// 2. DOM ELEMENTS & STATE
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
const srtInput = document.getElementById("srt-input");
const subStatus = document.getElementById("sub-status");
const clearSubBtn = document.getElementById("clear-sub-btn");

const workspace = document.getElementById("workspace");
const video = document.getElementById("video");
const toastEl = document.getElementById("toast");

const chatPanel = document.getElementById("chat-panel");
const messagesEl = document.getElementById("messages");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");
const clearChatBtn = document.getElementById("clear-chat-btn");

// Unique tab ID prevents reacting to our own Firebase playback writes
const clientId = Math.random().toString(36).slice(2, 10);

let currentUser = localStorage.getItem("movieRoomUser");
let serverOffset = 0;
let currentMediaUrl = "";
let latestPlayback = null;
let suppressLocalUntil = 0;
let ccEnabled = true;
let currentVttBlobUrl = null;
let cachedMessages = [];

// Track Firebase server clock offset so laptop & Android stay aligned
onValue(ref(db, ".info/serverTimeOffset"), (snap) => {
  serverOffset = snap.val() || 0;
});
const nowServer = () => Date.now() + serverOffset;

// =========================================================
// 3. USER IDENTITY ("Pratishtha" OR "Abhi")
// =========================================================
function setCurrentUser(name) {
  if (!ALLOWED_USERS.includes(name)) return;
  currentUser = name;
  localStorage.setItem("movieRoomUser", name);

  // Update header badge styling
  userPillName.textContent = name;
  userPill.classList.toggle("is-pratishtha", name === "Pratishtha");
  userPill.classList.toggle("is-abhi", name === "Abhi");

  userModal.classList.add("hidden");
  renderMessages(); // Re-align left/right bubbles immediately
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

function setSetupDrawerOpen(open) {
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

// =========================================================
// 5. SHARED MOVIE URL SYNC
// =========================================================
function loadSharedMovie() {
  const url = urlInput.value.trim();
  if (!url) return;

  set(mediaRef, { url, updatedAt: nowServer() });
  set(playbackRef, {
    isPlaying: false,
    time: 0,
    updatedAt: nowServer(),
    by: clientId,
    byName: currentUser || "Pratishtha"
  });

  setSetupDrawerOpen(false);
  showToast("Movie loaded for both");
}

loadUrlBtn.addEventListener("click", loadSharedMovie);
urlInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadSharedMovie();
});

onValue(mediaRef, (snap) => {
  const data = snap.val();
  if (!data || !data.url) {
    // Keep drawer open until a movie URL is set
    setSetupDrawerOpen(true);
    return;
  }

  if (data.url === currentMediaUrl) return;
  currentMediaUrl = data.url;
  urlInput.value = data.url;
  video.src = data.url;
  video.load();

  syncStatus.textContent = "Movie ready";
  setSetupDrawerOpen(false);
});

// =========================================================
// 6. PLAYBACK SYNC (DRIFT CORRECTION + LOOP GUARD)
// =========================================================
function pushPlayback(isPlaying) {
  if (Date.now() < suppressLocalUntil || !video.src) return;
  set(playbackRef, {
    isPlaying,
    time: video.currentTime,
    updatedAt: nowServer(),
    by: clientId,
    byName: currentUser || "Pratishtha"
  });
}

video.addEventListener("play", () => {
  syncDot.classList.add("live");
  pushPlayback(true);
});

video.addEventListener("pause", () => {
  syncDot.classList.remove("live");
  // Ignore temporary pause events triggered during scrubbing
  if (!video.seeking) pushPlayback(false);
});

video.addEventListener("seeked", () => pushPlayback(!video.paused));

function applyRemotePlayback(state, force) {
  if (!state || !video.src) return;

  // Prevent local event listeners from echoing this remote update back
  suppressLocalUntil = Date.now() + 900;

  const elapsed = state.isPlaying
    ? Math.max(0, (nowServer() - state.updatedAt) / 1000)
    : 0;
  const targetTime = state.time + elapsed;
  const drift = Math.abs(video.currentTime - targetTime);

  if (force || drift > 0.7) {
    video.currentTime = targetTime;
  }

  if (state.isPlaying && video.paused) {
    video.play().catch(() => {
      showToast("Tap video or hit Resync to start playback");
    });
  } else if (!state.isPlaying && !video.paused) {
    video.pause();
  }

  syncDot.classList.toggle("live", Boolean(state.isPlaying));
  syncStatus.textContent =
    `${state.byName} ${state.isPlaying ? "playing" : "paused"} • ${formatTime(targetTime)}`;
}

onValue(playbackRef, (snap) => {
  const state = snap.val();
  if (!state) return;
  latestPlayback = state;

  // Update status bar even for our own actions
  syncDot.classList.toggle("live", Boolean(state.isPlaying));
  syncStatus.textContent =
    `${state.byName} ${state.isPlaying ? "playing" : "paused"} • ${formatTime(state.time)}`;

  if (state.by === clientId) return;
  applyRemotePlayback(state, false);
});

// Auto-sync if a device joins mid-movie
video.addEventListener("loadedmetadata", () => {
  if (latestPlayback) applyRemotePlayback(latestPlayback, true);
  updateCaptionVisibility();
});

resyncBtn.addEventListener("click", () => {
  if (!latestPlayback) return showToast("Nothing to sync yet");
  applyRemotePlayback(latestPlayback, true);
  showToast("Synced");
});

// =========================================================
// 7. .SRT -> .VTT CONVERSION & SHARED SUBTITLES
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

function updateCaptionVisibility() {
  for (const track of video.textTracks) {
    track.mode = ccEnabled ? "showing" : "hidden";
  }
  ccBtn.classList.toggle("active", ccEnabled);
}

function renderSubtitles(vttText, fileName) {
  video.querySelectorAll("track").forEach((el) => el.remove());

  if (currentVttBlobUrl) {
    URL.revokeObjectURL(currentVttBlobUrl);
    currentVttBlobUrl = null;
  }

  if (!vttText) {
    subStatus.textContent = "No subtitles";
    return;
  }

  // Same-origin Blob URL avoids any CORS conflict on the video tag
  const blob = new Blob([vttText], { type: "text/vtt" });
  currentVttBlobUrl = URL.createObjectURL(blob);

  const track = document.createElement("track");
  track.kind = "subtitles";
  track.label = fileName || "Subtitles";
  track.srclang = "en";
  track.src = currentVttBlobUrl;
  track.default = true;
  video.appendChild(track);

  subStatus.textContent = fileName || "Subtitles loaded";
  requestAnimationFrame(updateCaptionVisibility);
}

srtInput.addEventListener("change", async (e) => {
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

  srtInput.value = "";
  showToast(`Loaded ${file.name}`);
});

clearSubBtn.addEventListener("click", () => {
  remove(subtitlesRef);
  showToast("Subtitles cleared");
});

ccBtn.addEventListener("click", () => {
  ccEnabled = !ccEnabled;
  updateCaptionVisibility();
});

onValue(subtitlesRef, (snap) => {
  const data = snap.val();
  renderSubtitles(data?.vtt || "", data?.name || "");
});

// =========================================================
// 8. LIVE CHAT
// =========================================================
function renderMessages() {
  const wasNearBottom =
    messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 60;

  messagesEl.innerHTML = "";

  cachedMessages.forEach((m) => {
    const senderName = ALLOWED_USERS.includes(m.name) ? m.name : "Abhi";
    const isOwn = senderName === currentUser;

    const item = document.createElement("div");
    item.className = [
      "msg",
      isOwn ? "own" : "partner",
      senderName === "Pratishtha" ? "from-pratishtha" : "from-abhi"
    ].join(" ");

    const meta = document.createElement("div");
    meta.className = "msg-meta";

    const sender = document.createElement("span");
    sender.className = "msg-sender";
    sender.textContent = senderName;

    const time = document.createElement("span");
    time.textContent = m.at
      ? new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "";

    meta.append(sender, time);

    const body = document.createElement("div");
    body.textContent = m.text || "";

    item.append(meta, body);
    messagesEl.appendChild(item);
  });

  if (wasNearBottom) {
    messagesEl.scrollTop = messagesEl.scrollHeight;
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
  messagesEl.scrollTop = messagesEl.scrollHeight;
});

clearChatBtn.addEventListener("click", () => {
  if (confirm("Clear all chat messages for both of you?")) {
    remove(chatRef);
  }
});

onValue(query(chatRef, limitToLast(120)), (snap) => {
  const next = [];
  snap.forEach((child) => {
    const val = child.val();
    if (val) next.push(val);
  });
  cachedMessages = next;
  renderMessages();
});
