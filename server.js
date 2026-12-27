import crypto from "node:crypto";
import { createServer, loadTls } from "./src/app.js";
import { lanPolicy, lanTls } from "./src/lan.js";
import { onlinePolicy } from "./src/online.js";

const list = (value) => (value ? value.split(",").map((s) => s.trim()).filter(Boolean) : []);
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
const online = process.argv.includes("--online") ? onlinePolicy(process.env) : null;
const lan = process.argv.includes("--lan") ? lanPolicy(process.env.LAN_IP, port) : null;
if (online && lan) throw new Error("Choose one mode");
const host = online ? "127.0.0.1" : lan?.ip ?? process.env.BIND_HOST ?? "127.0.0.1";
const dir = process.env.CERT_DIR || (lan ? "certs/lan" : "certs");
const tls = online ? null : lan ? lanTls(dir, host) : loadTls(dir);
if (!tls && host !== "127.0.0.1") throw new Error("Plain HTTP is restricted to loopback");
if (lan && process.env.JWT_SECRET && Buffer.byteLength(process.env.JWT_SECRET) < 32) {
  throw new Error("LAN JWT_SECRET must be at least 32 bytes, or unset for a random key");
}
const registration = process.env.ALLOW_REGISTRATION ?? "1";
if (!["0", "1"].includes(registration)) throw new Error("ALLOW_REGISTRATION must be 0 or 1");
const config = {
  registrationCodes: online && process.env.REGISTRATION_CODES ? process.env.REGISTRATION_CODES.split(",") : [],
  allowRegistration: !online && registration === "1",
  lan, online, tls,
  jwtSecret: process.env.JWT_SECRET || crypto.randomBytes(32).toString("hex"),
  usersFile: process.env.USERS_FILE || (online ? "data/online-users.json" : "data/users.json"),
  stunUrls: lan ? [] : list(process.env.STUN_URLS ?? "stun:stun.l.google.com:19302"),
  turnUrls: lan ? [] : list(process.env.TURN_URLS),
  turnSecret: lan ? undefined : process.env.TURN_SECRET,
};

createServer(config).listen(port, host, () => {
  const url = online?.origin ?? lan?.origin ?? `${tls ? "https" : "http"}://${host}:${port}`;
  console.log(`Server running at ${url}`);
  if (online) console.log(`HTTPS proxy required; upstream 127.0.0.1:${port}`);
  if (lan) console.log("LAN: direct calls only. Verify the CA on each device; never bypass certificate errors.");
});
