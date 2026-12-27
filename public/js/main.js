// Page flow: login -> lobby (camera preview, pick a room) -> call.
import * as api from "./api.js";
import { Signaling } from "./signaling.js";
import { Call } from "./call.js";

const $ = (id) => document.getElementById(id);

let session = null; // { token, user }
let signaling = null;
let joining = false;
let authenticating = false;
let call = null;
const tiles = new Map(); // peer id -> tile element

function show(view) {
  for (const v of ["loginView", "lobbyView", "callView"]) $(v).hidden = v !== view;
}

// ---- Login ----

let registrationCodeRequired = false;
function registrationMode(active) {
  $("loginView").querySelector("h2").textContent = active ? "Create account" : "Sign in";
  $("registrationLabel").hidden = !active;
  $("registrationCode").disabled = !active;
  $("registrationCode").required = active;
  $("registrationCode").value = "";
  $("password").autocomplete = active ? "new-password" : "current-password";
  $("loginBtn").textContent = active ? "Back to login" : "Log in";
  $("loginBtn").type = active ? "button" : "submit";
  $("registerBtn").type = registrationCodeRequired && !active ? "button" : "submit";
  $("loginError").textContent = "";
  if (active) $("username").focus();
}

$("registerBtn").addEventListener("click", () => {
  if (!authenticating && registrationCodeRequired && $("registrationLabel").hidden) registrationMode(true);
});
$("loginBtn").addEventListener("click", () => {
  if (!authenticating && !$("registrationLabel").hidden) registrationMode(false);
});

function refreshRegistration() {
  $("registerBtn").hidden = true;
  api.getConfig().then(({ allowRegistration, registrationCodeRequired: needsCode }) => {
    registrationCodeRequired = Boolean(needsCode);
    $("registerBtn").hidden = !allowRegistration;
    if (!authenticating && $("registrationLabel").hidden) registrationMode(false);
  }).catch(() => {
    $("loginError").textContent = "Unable to load server configuration";
  });
}
refreshRegistration();

$("logoutBtn").addEventListener("click", () => {
  leaveCall();
  signaling.close();
});

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (authenticating || session) return;
  authenticating = true;
  $("loginError").textContent = "";
  const registering = e.submitter?.dataset.action === "register" || !$("registrationLabel").hidden;
  const username = $("username").value.trim();
  const password = $("password").value;
  try {
    session = registering
      ? await api.register(username, password, registrationCodeRequired ? $("registrationCode").value.trim() : undefined)
      : await api.login(username, password);
    if (registrationCodeRequired) registrationMode(false);
    $("password").value = "";
    await connectSignaling();
  } catch (err) {
    session = null;
    $("loginError").textContent = err.message;
  } finally {
    authenticating = false;
  }
});

async function connectSignaling() {
  signaling = new Signaling();
  signaling.on("error", ({ message }) => {
    $("lobbyError").textContent = message;
    console.warn("signaling error:", message);
  });
  signaling.on("closed", ({ reason }) => {
    leaveCall();
    session = null;
    $("whoami").textContent = "";
    $("logoutBtn").hidden = true;
    $("roomName").value = "";
    $("loginError").textContent = reason ? `Disconnected: ${reason}` : "Disconnected from server";
    show("loginView");
    refreshRegistration();
  });
  const { lan, online } = await signaling.connect(session.token);
  const invitationOnly = lan || online;
  $("createRoom").hidden = !invitationOnly;
  $("relayOption").hidden = Boolean(invitationOnly);
  $("relayOnly").checked = false;
  $("roomName").value = invitationOnly ? "" : "demo";
  $("roomName").placeholder = invitationOnly ? "Invitation code" : "Room name";
  $("roomName").setAttribute("aria-label", $("roomName").placeholder);
  $("logoutBtn").hidden = false;
  $("whoami").textContent = `Signed in as ${session.user}`;
  show("lobbyView");
}

// ---- Lobby ----

$("joinForm").addEventListener("submit", (e) => {
  e.preventDefault();
  enterRoom($("roomName").value.trim());
});
$("createRoom").addEventListener("click", () => enterRoom(null));

async function enterRoom(room) {
  if (joining || call || !session) return;
  joining = true;
  $("lobbyError").textContent = "";
  const connection = signaling;
  try {
    const iceServers = await api.getIceServers(session.token);
    if (connection !== signaling || !session) return;
    const { invite, peers } = await connection.join(room);
    if (connection !== signaling || !session) return;
    const current = new Call({
      signaling: connection,
      iceServers,
      relayOnly: $("relayOnly").checked,
      media: getLocalMedia(),
      peers,
      ui: callUi,
    });
    call = current;
    await current.ready;
    if (call !== current) return;
    addTile("local", `You (${session.user})`, current.localStream, true);
    $("invitation").hidden = !invite;
    $("inviteCode").value = invite ?? "";
    $("roomLabel").textContent = $("createRoom").hidden ? `Room: ${room}` : "Private call";
    if (!$("createRoom").hidden) $("roomName").value = "";
    show("callView");
  } catch (err) {
    if (connection !== signaling || !session) return;
    if (call) leaveCall();
    $("lobbyError").textContent = err.message;
  } finally {
    joining = false;
  }
}

$("copyInvite").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("inviteCode").value);
    $("copyInvite").textContent = "Copied";
  } catch {
    $("inviteCode").select();
    $("copyInvite").textContent = "Copy selected code manually";
  }
});

// Camera + mic, falling back to audio only if there is no camera.
async function getLocalMedia() {
  const audio = { echoCancellation: true, noiseSuppression: true };
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio,
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
    });
  } catch (err) {
    if (err.name !== "NotFoundError") throw err;
    return navigator.mediaDevices.getUserMedia({ audio });
  }
}

// ---- Call view ----

const callUi = {
  addPeer: (id, user) => addTile(id, user, null, false),
  removePeer: (id) => {
    tiles.get(id)?.remove();
    tiles.delete(id);
  },
  peerStream: (id, stream) => {
    const video = tiles.get(id)?.querySelector("video");
    if (video && video.srcObject !== stream) video.srcObject = stream;
  },
  peerState: (id, state) => {
    const tile = tiles.get(id);
    if (!tile) return;
    tile.dataset.state = state;
    // Until media flows, show the ICE/DTLS progress instead of a silent black
    // tile. "failed" on a LAN usually means a firewall or blocked UDP.
    if (state !== "connected") {
      const badge = tile.querySelector(".badge");
      badge.textContent = state === "failed" ? "failed: no network path" : state;
      badge.dataset.level = state === "failed" ? "congested" : "";
    }
  },
  peerStats: (id, m, level) => {
    const tile = tiles.get(id);
    if (!tile) return;
    const badge = tile.querySelector(".badge");
    badge.textContent = level;
    badge.dataset.level = level;
    tile.dataset.level = level;
    tile.querySelector(".stats").textContent = formatStats(m);
  },
  chat: (user, text) => addChat(user, text),
  screenShareEnded: () => { $("screenBtn").textContent = "Share screen"; },
};

function addTile(id, name, stream, isLocal) {
  const tile = $("tileTemplate").content.firstElementChild.cloneNode(true);
  tile.dataset.peer = id;
  tile.querySelector(".name").textContent = name; // textContent: never parse names as HTML
  const video = tile.querySelector("video");
  if (isLocal) {
    video.muted = true; // never play our own mic back
    tile.classList.add("local");
  }
  if (stream) video.srcObject = stream;
  $("grid").appendChild(tile);
  tiles.set(id, tile);
}

const fmt = (v, digits = 0) => (v == null || Number.isNaN(v) ? "-" : v.toFixed(digits));

function formatStats({ out, in: inb, link }) {
  return [
    `path ${link.candidateType ?? "-"}  RTT ${fmt(link.rttMs)} ms  loss ${fmt(link.lossPct, 1)}%  jitter ${fmt(link.jitterMs)} ms`,
    `send ${out.width ?? "-"}x${out.height ?? "-"} ${fmt(out.fps)}fps ${fmt(out.kbps)} kbps` +
      (out.limitation && out.limitation !== "none" ? ` (limited: ${out.limitation})` : ""),
    `recv ${inb.width ?? "-"}x${inb.height ?? "-"} ${fmt(inb.fps)}fps ${fmt(inb.kbps)} kbps loss ${fmt(inb.lossPct, 1)}%`,
  ].join("\n");
}

function addChat(user, text) {
  const li = document.createElement("li");
  const who = document.createElement("strong");
  who.textContent = `${user}: `;
  li.append(who, document.createTextNode(text));
  $("chatLog").appendChild(li);
  li.scrollIntoView({ block: "end" });
}

$("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("chatInput").value.trim();
  if (!text || !call) return;
  call.sendChat(text);
  addChat(`${session.user} (you)`, text);
  $("chatInput").value = "";
});

$("micBtn").addEventListener("click", () => {
  const on = call.toggleTrack("audio");
  $("micBtn").textContent = on ? "Mute mic" : "Unmute mic";
});

$("camBtn").addEventListener("click", () => {
  const on = call.toggleTrack("video");
  $("camBtn").textContent = on ? "Camera off" : "Camera on";
});

$("screenBtn").addEventListener("click", async () => {
  try {
    if (call.screenTrack) {
      await call.stopScreenShare();
    } else {
      if (await call.startScreenShare()) $("screenBtn").textContent = "Stop sharing";
    }
  } catch (err) {
    console.warn("screen share:", err);
  }
});

$("hangupBtn").addEventListener("click", () => {
  leaveCall();
  show("lobbyView");
});

function leaveCall() {
  call?.hangup();
  call = null;
  $("inviteCode").value = "";
  $("invitation").hidden = true;
  $("copyInvite").textContent = "Copy code";
  $("micBtn").textContent = "Mute mic";
  $("camBtn").textContent = "Camera off";
  $("screenBtn").textContent = "Share screen";
  for (const tile of tiles.values()) tile.remove();
  tiles.clear();
  $("chatInput").value = "";
  $("chatLog").replaceChildren();
}
