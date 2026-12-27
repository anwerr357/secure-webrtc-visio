// Explicit, temporary internet demo. No LAN files, existing accounts or secrets.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createServer } from "../src/app.js";
import { createAuth } from "../src/auth.js";
import { onlinePolicy } from "../src/online.js";

export function tunnelOrigin(line) {
  return line.match(/(?:^|\s)(https:\/\/[a-z0-9-]+\.trycloudflare\.com)(?=\s|$)/)?.[1];
}

// Start on an OS-assigned loopback port. Refuse all traffic until the tunnel
// reports its exact public origin. Never trust the first incoming Host header.
export async function makeDemo() {
  const online = { accepts: () => false };
  const config = {
    online, jwtSecret: randomBytes(32).toString("hex"), allowRegistration: false,
    registrationCodes: Array.from({ length: 2 }, () => randomBytes(16).toString("hex")),
    usersFile: null, stunUrls: ["stun:stun.l.google.com:19302"], turnUrls: [],
  };
  const auth = createAuth(config);
  const accounts = [];
  for (const username of ["demo_a", "demo_b"]) {
    const password = randomBytes(18).toString("base64url");
    await auth.register(username, password);
    accounts.push({ username, password });
  }
  const server = createServer(config, auth);
  function activate(origin) {
    if (online.origin || tunnelOrigin(origin) !== origin || !origin) throw new Error("Invalid tunnel origin");
    Object.assign(online, onlinePolicy({ BACKEND_ORIGIN: origin, JWT_SECRET: config.jwtSecret }));
  }
  return { server, accounts, activate, registrationCodes: config.registrationCodes };
}

async function run() {
  const { server, accounts, activate, registrationCodes } = await makeDemo();
  const tunnel = process.env.CLOUDFLARED || "./.demo-tools/cloudflared";
  let child, timer, stopped = false;
  const stop = (reason) => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    if (reason) {
      console.error(reason);
      process.exitCode = 1;
    }
    child?.kill("SIGTERM");
    server.close();
    server.closeAllConnections();
    for (const client of sockets) client.destroy();
  };
  const sockets = new Set();
  server.on("connection", (s) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => stop());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const target = "http://127.0.0.1:" + server.address().port;
  console.log("Ouverture d’un lien HTTPS temporaire pour Secure Visio…");
  child = spawn(tunnel, ["tunnel", "--no-autoupdate", "--url", target], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.on("error", (err) => stop("Impossible de lancer cloudflared : " + err.message));
  child.on("exit", () => stop("Le tunnel a été interrompu."));
  timer = setTimeout(() => stop("Pas de lien après 45 s. Vérifie la connexion et la configuration cloudflared."), 45000);
  let ready = false;
  createInterface({ input: child.stderr }).on("line", (line) => {
    if (ready || stopped) return;
    const origin = tunnelOrigin(line);
    if (!origin) return;
    activate(origin);
    ready = true;
    clearTimeout(timer);
    console.log("\nLien temporaire : " + origin);
    console.log("Garde ces identifiants privés :");
    for (const {username, password} of accounts) console.log("  " + username + " : " + password);
    console.log("Codes d’inscription privés, un seul compte par code :");
    for (const code of registrationCodes) console.log("  " + code);
    console.log("Ctrl+C pour arrêter la démo et supprimer les comptes.");
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await run();
