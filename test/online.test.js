import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { duplexPair } from "node:stream";
import http from "node:http";
import { once } from "node:events";
import { WebSocket } from "ws";
import { prepare } from "../scripts/prepare-vercel.mjs";
import { onlinePolicy } from "../src/online.js";
import { createAuth } from "../src/auth.js";
import { createServer } from "../src/app.js";

const env = {
  BACKEND_ORIGIN: "https://api.example.org", FRONTEND_ORIGIN: "https://visio.example.org",
  JWT_SECRET: randomBytes(32).toString("hex"),
};
const online = onlinePolicy(env);
const headers = { Host: "api.example.org", Origin: online.frontend, "X-Forwarded-Proto": "https" };

test("only an HTTPS backend origin is allowed; Vercel staging only contains the static client", (t) => {
  const root = mkdtempSync(join(tmpdir(), "visio-static-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const url of ["http://api.example.org", "https://user:pass@api.example.org", "https://api.example.org/path",
    "https://192.168.1.145:3000", "https://api.example.org?a=b"]) assert.throws(() => prepare(url, root));
  const out = prepare(online.origin, root);
  assert.deepEqual(readdirSync(out).sort(), ["public", "vercel.json"]);
  assert.deepEqual(readdirSync(join(out, "public")).sort(), ["index.html", "js", "style.css"]);
  assert.deepEqual(readdirSync(join(out, "public/js")).sort(),
    ["api.js", "call.js", "endpoint.js", "main.js", "qos.js", "signaling.js", "stats.js"]);
  assert.match(readFileSync(join(out, "public/js/endpoint.js"), "utf8"), /https:\/\/api.example.org/);
  assert.match(readFileSync(join(out, "vercel.json"), "utf8"), /wss:\/\/api.example.org/);
  assert.doesNotMatch(readFileSync(join(out, "vercel.json"), "utf8"), new RegExp(env.JWT_SECRET));
});

test("the online policy requires the configured host, HTTPS and an exact browser origin", () => {
  for (const settings of [{ JWT_SECRET: "short" }, { ALLOW_REGISTRATION: "1" }, { TURN_URLS: "turn:example.org" },
    { FRONTEND_ORIGIN: "http://example.org" }]) assert.throws(() => onlinePolicy({ ...env, ...settings }));
  for (const changes of [{ Host: "other.example.org" }, { Origin: "https://evil.example.org" },
    { "X-Forwarded-Proto": "http" }]) {
    const req = { headers: Object.fromEntries(Object.entries({ ...headers, ...changes }).map(([k,v]) => [k.toLowerCase(), v])) };
    assert.equal(online.accepts(req), false);
    assert.equal(online.accepts(req, true), false);
  }
});

test("the online API and WebSocket use the same private invitation policy", {timeout: 5000}, async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "visio-online-"));
  const config = { online, usersFile: join(tmp, "accounts.json"), jwtSecret: env.JWT_SECRET,
    allowRegistration: false, stunUrls: [], turnUrls: [] };
  const auth = createAuth(config);
  const token = await auth.register("alice", "temporary-password");
  let server = createServer(config);
  const sockets = [];
  t.after(() => {
    for (const s of sockets) s.destroy();
    server.close();
    rmSync(tmp, { recursive: true, force: true });
  });
  function agent() {
    const a = new http.Agent();
    a.createConnection = () => {
      const [client, socket] = duplexPair();
      sockets.push(client, socket);
      Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
      server.emit("connection", socket);
      return client;
    };
    return a;
  }
  async function request(path, method, extra = {}, body) {
    const r = http.request("http://127.0.0.1" + path, { agent: agent(), method, headers: { ...headers, ...extra } });
    r.end(JSON.stringify(body));
    const [res] = await once(r, "response");
    res.resume();
    return res;
  }
  const preflight = await request("/api/login", "OPTIONS");
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers["access-control-allow-origin"], online.frontend);
  assert.equal((await request("/api/register", "POST")).statusCode, 403);
  assert.equal((await request("/api/config", "GET", {Origin: "https://other.example.org"})).statusCode, 403);
  assert.equal((await request("/api/ice", "GET", {Authorization: "Bearer " + token})).statusCode, 200);
  const ws = new WebSocket("ws://127.0.0.1/ws", { agent: agent(), headers });
  await once(ws, "open");
  async function exchange(msg) {
    const result = once(ws, "message");
    ws.send(JSON.stringify(msg));
    return JSON.parse((await result)[0]);
  }
  assert.equal((await exchange({ type: "auth", token })).online, true);
  assert.equal((await exchange({ type: "join", room: "demo" })).type, "error");
  const { invite } = await exchange({ type: "create" });
  assert.match(invite, /^[a-f0-9]{32}$/);
  ws.send(JSON.stringify({ type: "leave" }));
  assert.equal((await exchange({ type: "join", room: invite })).type, "error");
  ws.terminate();

  const registrationCode = randomBytes(16).toString("hex");
  const withCodes = { ...config, registrationCodes: [registrationCode] };
  const enroll = username => request("/api/register", "POST", { "Content-Type": "application/json" },
    { username, password: "example-password", registrationCode });
  server.close();
  server = createServer(withCodes);
  assert.equal((await enroll("carol")).statusCode, 201);
  assert.ok(!readFileSync(config.usersFile, "utf8").includes(registrationCode));
  server.close();
  server = createServer(withCodes);
  assert.equal((await enroll("david")).statusCode, 403);
  assert.equal((await request("/api/login", "POST", { "Content-Type": "application/json" },
    { username: "carol", password: "example-password" })).statusCode, 200);
});

test("the demo only accepts its assigned tunnel origin and two temporary accounts", async (t) => {
  const { makeDemo, tunnelOrigin } = await import("../scripts/demo.mjs");
  const origin = "https://example-test.trycloudflare.com";
  assert.equal(tunnelOrigin("2026-12-27 INF |  " + origin + " |"), origin);
  for (const fake of [origin + ".example.org", origin + "/path", "http://example-test.trycloudflare.com"]) {
    assert.equal(tunnelOrigin(fake), undefined);
  }
  const demo = await makeDemo();
  const sockets = [];
  t.after(() => {
    for (const s of sockets) s.destroy();
    demo.server.close();
  });
  const agent = new http.Agent();
  agent.createConnection = () => {
    const [client, socket] = duplexPair();
    sockets.push(client, socket);
    Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
    demo.server.emit("connection", socket);
    return client;
  };
  const headers = { Host: new URL(origin).host, Origin: origin, "X-Forwarded-Proto": "https",
    "Content-Type": "application/json" };
  async function request(path, body) {
    const r = http.request("http://127.0.0.1" + path, { agent, method: body ? "POST" : "GET", headers });
    r.end(JSON.stringify(body));
    const [res] = await once(r, "response");
    let result = "";
    for await (const chunk of res) result += chunk;
    return { status: res.statusCode, result, headers: res.headers };
  }
  assert.equal((await request("/api/config")).status, 403);
  demo.activate(origin);
  assert.throws(() => demo.activate(origin));
  assert.deepEqual(JSON.parse((await request("/api/config")).result),
    { allowRegistration: true, registrationCodeRequired: true });
  assert.equal((await request("/api/register", {username: "guest", password: "example-password"})).status, 403);
  assert.equal((await request("/data/users.json")).status, 404);
  assert.equal((await request("/certs/lan/ca.pem")).status, 404);
  assert.match((await request("/")).headers["content-security-policy"], /wss:/);
  assert.deepEqual(demo.accounts.map(a => a.username), ["demo_a", "demo_b"]);
  const peers = [];
  for (const account of demo.accounts) {
    const login = await request("/api/login", account);
    assert.equal(login.status, 200);
    const { token } = JSON.parse(login.result);
    const ws = new WebSocket("ws://127.0.0.1/ws", { agent, headers });
    t.after(() => ws.terminate());
    await once(ws, "open");
    ws.exchange = async (msg) => {
      const result = once(ws, "message");
      ws.send(JSON.stringify(msg));
      return JSON.parse((await result)[0]);
    };
    assert.equal((await ws.exchange({ type: "auth", token })).online, true);
    peers.push(ws);
  }
  const { invite } = await peers[0].exchange({ type: "create" });
  const joined = await peers[1].exchange({ type: "join", room: invite });
  assert.equal(joined.peers[0].user, "demo_a");
  assert.equal((await request("/api/login", { username: "test_a", password: "example-password" })).status, 401);
  const [first, second] = demo.registrationCodes;
  assert.match(first, /^[a-f0-9]{32}$/);
  assert.notEqual(first, second);
  const account = { username: "guest", password: "example-password" };
  const signup = (username, registrationCode) => request("/api/register", { ...account, username, registrationCode });
  assert.equal((await signup("guest", invite)).status, 403);
  assert.equal((await signup("demo_a", first)).status, 409);
  const attempts = await Promise.all([signup("guest", first), signup("guest2", first)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [201, 403]);
  const winner = JSON.parse(attempts.find(r => r.status === 201).result);
  assert.equal((await request("/api/login", { ...account, username: winner.user })).status, 200);
  assert.equal((await signup("guest3", first)).status, 403);
  // Simulate the second participant arriving from another address behind the proxy.
  headers["X-Forwarded-For"] = "192.0.2.32";
  assert.equal((await signup("guest3", second)).status, 201);
  assert.deepEqual(JSON.parse((await request("/api/config")).result), { allowRegistration: false });
  assert.equal((await signup("guest4", second)).status, 403);
});
