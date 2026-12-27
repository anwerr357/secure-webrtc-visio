// Real TLS, HTTP and WebSocket framing over in-memory streams (Node >=22.6).
// No network interface or externally reachable test port is needed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { duplexPair } from "node:stream";
import tls from "node:tls";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";
import { createServer } from "../src/app.js";
import { lanPolicy, lanTls } from "../src/lan.js";
import { lanBrowserEnv } from "../scripts/lan-browser-env.mjs";

const ip = "192.168.15.4";
const nic = { wifi: [{ family: "IPv4", address: ip, cidr: ip + "/24" }] };
const lan = lanPolicy(ip, 3000, nic);
const jwtSecret = "test-only-secret-for-lan-integration";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "visio-lan-"));
const config = {
  lan, jwtSecret, usersFile: path.join(tmp, "users.json"),
  stunUrls: ["stun:example.org"], turnUrls: ["turn:example.org"], turnSecret: "unused",
};
let server, ca;
const defaultAddress = "192.168.15.9";
function start(options = {}) {
  const instance = createServer({ ...config, tls: lanTls(tmp, ip), ...options });
  // The test streams have no TCP address. Supply the common address once
  // per TLS connection; a test may override it for a single request.
  instance.on("secureConnection", (socket) => {
    Object.defineProperty(socket, "remoteAddress", { value: defaultAddress, configurable: true });
  });
  return instance;
}
const agents = new Set();
const sockets = new Set();

before(() => {
  execFileSync("bash", ["scripts/gen-certs.sh", "--lan"], {
    env: { ...process.env, LAN_IP: ip, HOME: tmp, CERT_DIR: tmp }, stdio: "ignore",
  });
  ca = fs.readFileSync(path.join(tmp, "ca.pem"));
  server = start();
});

after(() => {
  for (const agent of agents) agent.destroy();
  for (const socket of sockets) socket.destroy();
  server?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function agentFor(remoteAddress = defaultAddress, trusted = true) {
  const agent = new https.Agent({ keepAlive: false });
  agents.add(agent);
  agent.createConnection = () => {
    const [client, incoming] = duplexPair();
    // A duplexPair has no TCP address. Supply the fixture on the TLS socket.
    if (trusted && remoteAddress !== defaultAddress) server.once("secureConnection", (socket) => {
      Object.defineProperty(socket, "remoteAddress", { value: remoteAddress });
    });
    server.emit("connection", incoming);
    incoming.on("end", () => incoming.destroy());
    client.on("end", () => client.destroy());
    const connection = tls.connect({ socket: client, ca: trusted ? ca : undefined, host: ip });
    sockets.add(connection);
    sockets.add(incoming);
    return connection;
  };
  return agent;
}

function request(route, { body, token, agent = agentFor(), origin = lan.origin } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(lan.origin + route, {
      agent, method: body ? "POST" : "GET",
      headers: {
        Origin: origin, "Content-Type": "application/json",
        ...(token && { Authorization: "Bearer " + token }),
      },
    }, (res) => {
      let text = "";
      res.on("data", (data) => { text += data; });
      res.on("end", () => resolve({ status: res.statusCode, text, headers: res.headers }));
    });
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });
}

test("LAN rejects public or unassigned IPs, plaintext and incorrect certificates", () => {
  for (const bad of ["0.0.0.0", "127.0.0.1", "8.8.8.8", "192.168.15.99", "::1", undefined]) {
    assert.throws(() => lanPolicy(bad, 3000, nic));
  }
  assert.throws(() => createServer(config), /requires TLS/);
  assert.throws(() => lanTls(tmp, "192.168.15.5"), /Invalid LAN certificate/);
  assert.throws(() => lanTls(path.join(tmp, "missing"), ip));
  assert.equal(fs.statSync(path.join(tmp, "key.pem")).mode & 0o777, 0o600);
  assert.equal(lan.accepts({ socket: { remoteAddress: ip }, headers: { host: ip + ":3000" } }), false);
});

test("LAN E2E only imports the verified CA into a temporary Chrome store", () => {
  const calls = [];
  const run = (cmd, args, { env }) => calls.push({ cmd, args, env });
  const env = lanBrowserEnv(tmp, tmp, ip, run);
  assert.equal(env.HOME, path.join(tmp, "chrome-home"));
  const db = "sql:" + path.join(env.HOME, ".pki", "nssdb");
  assert.deepEqual(calls, [
    { cmd: "certutil", args: ["-d", db, "-N", "--empty-password"], env },
    { cmd: "certutil", args: ["-d", db, "-A", "-t", "C,,", "-n", "Secure Visio LAN CA",
      "-i", path.join(tmp, "ca.pem")], env },
  ]);
  assert.throws(() => lanBrowserEnv(tmp, tmp, "192.168.15.5", run), /Invalid LAN certificate/);
  assert.equal(calls.length, 2);
});

test("HTTPS requires trusted CA, same subnet and valid origin", async () => {
  await assert.rejects(request("/", { agent: agentFor(ip, false) }), /certificate|issuer/i);
  assert.equal((await request("/")).status, 200);
  assert.equal((await request("/", { agent: agentFor("192.168.16.9") })).status, 403);
  assert.equal((await request("/", { origin: "https://other.example" })).status, 403);
  assert.equal((await request("/api/ice")).status, 401);
});

async function account(username) {
  const res = await request("/api/register", { body: { username, password: "test-password" } });
  assert.equal(res.status, 201);
  assert.equal(res.headers["cache-control"], "no-store");
  return JSON.parse(res.text).token;
}

function connect(origin = lan.origin, agent = agentFor()) {
  return new WebSocket(lan.origin.replace("https:", "wss:") + "/ws", { agent, origin, closeTimeout: 500 });
}

test("WSS rejects missing, foreign or off-subnet origins before authentication", async () => {
  for (const [origin, agent] of [[""], ["https://other.example"], [lan.origin, agentFor("10.1.1.2")]]) {
    const ws = connect(origin, agent);
    assert.match((await once(ws, "error"))[0].message, /401/);
  }
});

async function peer(t, token) {
  const ws = connect();
  t.after(() => ws.terminate());
  const queue = [];
  const waiting = [];
  ws.on("message", (data) => {
    const msg = JSON.parse(data);
    if (waiting.length) waiting.shift()(msg);
    else queue.push(msg);
  });
  ws.next = () => queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiting.push(r));
  ws.write = (msg) => ws.send(JSON.stringify(msg));
  await once(ws, "open");
  ws.write({ type: "auth", token });
  const welcome = await ws.next();
  assert.equal(welcome.lan, true);
  ws.id = welcome.id;
  return ws;
}

test("only invited peers receive signaling; last departure revokes the invitation", { timeout: 5000 }, async (t) => {
  const token = await account("alice");
  const ice = await request("/api/ice", { token });
  assert.deepEqual(JSON.parse(ice.text), { iceServers: [] });
  const alice = await peer(t, token);
  const duplicate = await peer(t, token);
  const bob = await peer(t, await account("bob"));
  const eve = await peer(t, await account("eve"));
  alice.write({ type: "create" });
  const { invite } = await alice.next();
  assert.match(invite, /^[a-f0-9]{32}$/);
  duplicate.write({ type: "join", room: invite });
  assert.equal((await duplicate.next()).message, "Account already in this call");
  for (const room of ["demo", undefined, "0".repeat(32)]) {
    eve.write({ type: "join", room });
    assert.equal((await eve.next()).message, "Invalid or expired invitation");
  }
  eve.write({ type: "offer", to: alice.id, data: {} });
  assert.equal((await eve.next()).message, "Unknown peer");
  bob.write({ type: "join", room: invite });
  assert.deepEqual(await bob.next(), { type: "joined", peers: [{ id: alice.id, user: "alice" }] });
  assert.deepEqual(await alice.next(), { type: "peer-joined", id: bob.id, user: "bob" });
  for (const payload of [
    { type: "answer", data: { type: "offer", sdp: "v=0\r\n" } },
    { type: "ice", data: { candidate: "candidate:1 1 udp", sdpMLineIndex: -1 } },
    { type: "offer", data: [] },
  ]) {
    bob.write({ ...payload, to: alice.id });
    assert.equal((await bob.next()).message, "Invalid signaling payload");
  }
  bob.write({ type: "offer", to: alice.id, data: { type: "offer", sdp: "v=0\r\n" } });
  assert.deepEqual(await alice.next(), { type: "offer", from: bob.id, data: { type: "offer", sdp: "v=0\r\n" } });
  bob.write({ type: "leave" });
  assert.equal((await alice.next()).type, "peer-left");
  alice.write({ type: "leave" });
  alice.write({ type: "test" });
  await alice.next();
  eve.write({ type: "join", room: invite });
  assert.equal((await eve.next()).message, "Invalid or expired invitation");
});

test("WSS closes at JWT expiry and refuses a token from another mode", { timeout: 5000 }, async (t) => {
  const token = await account("dave");
  const wrong = jwt.sign({ sub: "dave" }, jwtSecret, { expiresIn: "2h", audience: "secure-visio" });
  assert.equal((await request("/api/ice", { token: wrong })).status, 401);
  const short = jwt.sign({ sub: "dave" }, jwtSecret, { expiresIn: "2s", audience: lan.origin });
  const ws = await peer(t, short);
  assert.equal((await once(ws, "close"))[0], 4001);
});

test("an oversized frame closes only the offending connection", { timeout: 5000 }, async (t) => {
  const token = await account("frank");
  const ws = await peer(t, token);
  const closed = once(ws, "close");
  ws.send("x".repeat(65537));
  assert.equal((await closed)[0], 1009);
  assert.equal((await request("/api/ice", { token })).status, 200);
});

test("an invalid accounts file is preserved and prevents startup", () => {
  const usersFile = path.join(tmp, "damaged.json");
  fs.writeFileSync(usersFile, "{broken");
  assert.throws(() => start({ usersFile }), SyntaxError);
  assert.equal(fs.readFileSync(usersFile, "utf8"), "{broken");
});

test("closed registration retains existing accounts and blocks new ones", async () => {
  const body = { username: "guest", password: "test-password" };
  const attempts = await Promise.all([
    request("/api/register", { body }),
    request("/api/register", { body }),
  ]);
  assert.deepEqual(attempts.map((res) => res.status).sort(), [201, 409]);
  server.close();
  server = start({ allowRegistration: false });
  assert.deepEqual(JSON.parse((await request("/api/config")).text), { allowRegistration: false });
  assert.equal((await request("/api/register", { body: { ...body, username: "newcomer" } })).status, 403);
  assert.equal((await request("/api/login", { body })).status, 200);
});
