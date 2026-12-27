// WebSocket signaling server.
//
// WebRTC does not define how two browsers find each other: before media can
// flow they must exchange an SDP offer/answer (codecs, encryption
// fingerprints) and ICE candidates (possible network addresses). This server
// only relays those messages between members of the same room. It never sees
// audio or video: media goes peer to peer (or through TURN), encrypted.
//
// Protocol (JSON messages):
//   client -> server: auth {token} | create (private) | join {room} | leave
//                     offer|answer|ice {to, data}
//   server -> client: welcome {id, user, lan?} | joined {room? or invite?, peers}
//                     peer-joined {id, user} | peer-left {id}
//                     offer|answer|ice {from, data} | error {message}
import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { validRelay } from "./protocol.js";

const ROOM_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const MAX_PEERS_PER_ROOM = 6; // mesh: every peer uploads to every other peer
const AUTH_TIMEOUT_MS = 5000;
const RELAY_TYPES = new Set(["offer", "answer", "ice"]);

export function attachSignaling(server, { verifySession }, lan, online) {
  const access = lan || online;
  const privateCall = Boolean(access);
  // maxPayload: an SDP is a few KB; anything far bigger is abuse.
  const wss = new WebSocketServer({
    server, path: "/ws", maxPayload: 64 * 1024,
    closeTimeout: lan ? 2000 : 30000,
    verifyClient: access ? ({ req }) => access.accepts(req, true) : undefined,
  });
  const rooms = new Map(); // room name (or LAN invitation) -> Map(peer id -> client)

  wss.on("connection", (ws, req) => {
    const client = {
      ws,
      id: crypto.randomUUID(),
      user: null,
      room: null,
      bucket: tokenBucket({ capacity: 40, perSecond: 20 }),
    };
    ws.alive = true;
    log(req, "connected", client.id);

    // The token is sent as the first message rather than in the URL, because
    // URLs end up in proxy and server logs. No valid auth in 5 s -> closed.
    const authTimer = setTimeout(() => ws.close(4001, "Authentication timeout"), AUTH_TIMEOUT_MS);

    let expiryTimer;
    ws.on("pong", () => { ws.alive = true; });

    // ws emits an error on oversized or malformed frames. An unhandled
    // error would terminate the entire process, including unrelated calls.
    // ws already starts a close handshake for protocol errors. Leave the
    // room immediately but let it deliver the appropriate close code.
    ws.on("error", () => leaveRoom(client));
    ws.on("message", (raw, binary) => {
      if (binary) return ws.close(1003, "Text messages only");
      if (ws.readyState !== ws.OPEN) return;
      if (client.expiresAt && Date.now() >= client.expiresAt) return expire();
      if (!client.bucket()) return send(ws, { type: "error", message: "Rate limit exceeded" });

      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return send(ws, { type: "error", message: "Invalid JSON" });
      }
      if (!msg || typeof msg.type !== "string" || msg.type.length > 32) {
        return send(ws, { type: "error", message: "Missing type" });
      }

      if (!client.user) {
        if (msg.type !== "auth") return ws.close(4001, "Authenticate first");
        if (typeof msg.token !== "string" || Object.keys(msg).length !== 2) {
          return ws.close(4001, "Invalid token");
        }
        const session = verifySession(msg.token);
        if (!session) return ws.close(4001, "Invalid token");
        clearTimeout(authTimer);
        Object.assign(client, session);
        expiryTimer = setTimeout(expire, client.expiresAt - Date.now());
        return send(ws, { type: "welcome", id: client.id, user: client.user, ...(lan && { lan: true }), ...(online && { online: true }) });
      }

      handle(client, msg);
    });

    function expire() {
      leaveRoom(client);
      ws.close(4001, "Session expired");
    }

    ws.on("close", () => {
      clearTimeout(authTimer);
      clearTimeout(expiryTimer);
      leaveRoom(client);
      log(req, "disconnected", client.id);
    });
  });

  function handle(client, msg) {
    if (["create", "join", "leave"].includes(msg.type) &&
        Object.keys(msg).some((key) => key !== "type" && !(msg.type === "join" && key === "room"))) {
      return send(client.ws, { type: "error", message: "Unexpected fields" });
    }
    if (msg.type === "create" && privateCall) return joinRoom(client, crypto.randomBytes(16).toString("hex"), true);
    if (msg.type === "join") return joinRoom(client, msg.room, false);
    if (msg.type === "leave") return leaveRoom(client);

    if (RELAY_TYPES.has(msg.type)) {
      // A peer may only talk to peers in its own room: you cannot inject an
      // offer into somebody else's call by guessing their id.
      const target = client.room && rooms.get(client.room)?.get(msg.to);
      if (!target || target === client) return send(client.ws, { type: "error", message: "Unknown peer" });
      if (!validRelay(msg)) {
        return send(client.ws, { type: "error", message: "Invalid signaling payload" });
      }
      return send(target.ws, { type: msg.type, from: client.id, data: msg.data });
    }

    send(client.ws, { type: "error", message: "Unknown type" });
  }

  function joinRoom(client, room, creating) {
    if (client.room) return send(client.ws, { type: "error", message: "Leave the current room first" });
    if (privateCall && !creating && (typeof room !== "string" || !rooms.has(room))) {
      return send(client.ws, { type: "error", message: "Invalid or expired invitation" });
    }
    if (typeof room !== "string" || !ROOM_RE.test(room)) {
      return send(client.ws, { type: "error", message: "Room: 1-32 letters, digits, - or _" });
    }
    const members = rooms.get(room) ?? new Map();
    if (privateCall && [...members.values()].some((p) => p.user === client.user)) {
      return send(client.ws, { type: "error", message: "Account already in this call" });
    }
    if (members.size >= MAX_PEERS_PER_ROOM) {
      return send(client.ws, { type: "error", message: "Room is full" });
    }

    const peers = [...members.values()].map((p) => ({ id: p.id, user: p.user }));
    members.set(client.id, client);
    rooms.set(room, members);
    client.room = room;

    // The newcomer gets the list of existing peers and will send each one an
    // offer. Existing peers only wait for that offer. Having exactly one side
    // start avoids both sides sending offers at the same time ("glare").
    // Do not disclose the invitation in room events or logs.
    const details = privateCall ? (creating ? { invite: room } : {}) : { room };
    send(client.ws, { type: "joined", ...details, peers });
    broadcast(members, client.id, { type: "peer-joined", id: client.id, user: client.user });
    console.log(`[room ${privateCall ? "private" : room}] ${client.user} joined (${members.size} peers)`);
  }

  function leaveRoom(client) {
    const members = client.room && rooms.get(client.room);
    if (!members) return;
    members.delete(client.id);
    broadcast(members, client.id, { type: "peer-left", id: client.id });
    if (members.size === 0) rooms.delete(client.room);
    console.log(`[room ${privateCall ? "private" : client.room}] ${client.user} left`);
    client.room = null;
  }

  // Detect dead connections (laptop closed, network cut) that never send a
  // close frame, so they do not stay in rooms forever.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false; // set back to true when the pong arrives
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref();
  server.on("close", () => clearInterval(heartbeat));

  return wss;
}

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(members, exceptId, msg) {
  for (const [id, peer] of members) if (id !== exceptId) send(peer.ws, msg);
}

// Allows short bursts (capacity) but caps the sustained rate (perSecond).
function tokenBucket({ capacity, perSecond }) {
  let tokens = capacity;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(capacity, tokens + ((now - last) / 1000) * perSecond);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

function log(req, event, id) {
  console.log(`[ws] ${event} ${id} from ${req.socket.remoteAddress}`);
}
