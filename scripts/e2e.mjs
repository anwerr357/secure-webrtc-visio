// End-to-end check: starts the server, opens 3 headless Chrome users with fake
// cameras, puts them in one room and verifies that video, QoS stats and chat
// really flow between them. Takes a screenshot for the docs.
//   npm run e2e                 (STUN/host candidates)
//   RELAY=1 npm run e2e         (forces TURN relay, needs coturn + TURN_* env)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { lanBrowserEnv } from "./lan-browser-env.mjs";

const PORT = 3456;
// LAN=1 requires an explicit IP and the project's LAN certificate chain.
const LAN = process.env.LAN === "1";
const lanIp = process.env.LAN_IP;
if (LAN && !lanIp) throw new Error("LAN=1 requires LAN_IP (see README)");
const BASE = LAN ? `https://${lanIp}:${PORT}` : `http://localhost:${PORT}`;
const ROOM = `e2e${Date.now() % 100000}`;
const RELAY = process.env.RELAY === "1";
if (LAN && RELAY) throw new Error("LAN calls use direct ICE only");
const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";
const certDir = process.env.CERT_DIR || "certs/lan";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "visio-e2e-"));
const server = spawn(process.execPath, LAN ? ["server.js", "--lan"] : ["server.js"], {
  env: {
    ...process.env, ALLOW_REGISTRATION: "1", PORT, USERS_FILE: path.join(tmp, "users.json"),
    CERT_DIR: LAN ? certDir : path.join(tmp, "none"),
    BIND_HOST: "127.0.0.1",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
const check = (ok, label) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) process.exitCode = 1;
};

try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.once("exit", (code) => reject(new Error(`Server exited (${code})`)));
    server.stdout.on("data", (d) => String(d).includes("running") && resolve());
  });
  browser = await chromium.launch({
    executablePath: CHROME,
    ...(LAN && process.platform === "linux" && { env: lanBrowserEnv(tmp, certDir, lanIp) }),
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  });
  let invite;
  const names = ["alice", "bob", "carol"].map((n) => `${n}${Date.now() % 10000}`);
  const pages = [];
  for (const name of names) {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.on("console", (m) => m.type() === "error" && console.log(`[${name}] ${m.text()}`));
    // Inspect the actual call, not an unrelated synthetic SDP offer.
    await page.addInitScript(() => {
      window.testPeers = [];
      window.mediaRequests = 0;
      const devices = navigator.mediaDevices;
      const getMedia = devices.getUserMedia.bind(devices);
      devices.getUserMedia = (...args) => {
        window.mediaRequests++;
        return getMedia(...args);
      };
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(...args) {
          super(...args);
          window.testPeers.push(this);
        }
      };
    });
    await page.goto(BASE);
    await page.fill("#username", name);
    await page.fill("#password", "password123");
    await page.click('button[data-action="register"]');
    await page.waitForSelector("#lobbyView:not([hidden])");
    if (LAN && !invite) {
      await page.click("#createRoom");
    } else {
      if (LAN && pages.length === 1) {
        await page.fill("#roomName", "0".repeat(32));
        await page.click("#joinForm button");
        await page.waitForFunction(() => document.querySelector("#lobbyError").textContent.includes("Invalid"));
        check(await page.isHidden("#callView") && await page.evaluate(() => window.mediaRequests === 0),
          "invalid invitation is rejected before camera or microphone access");
      }
      await page.fill("#roomName", invite ?? ROOM);
      if (RELAY) await page.check("#relayOnly");
      await page.click("#joinForm button");
    }
    await page.waitForSelector("#callView:not([hidden])");
    if (LAN && !invite) {
      invite = await page.inputValue("#inviteCode");
      if (!/^[a-f0-9]{32}$/.test(invite)) throw new Error("Missing invitation");
    }
    pages.push(page);
  }

  // Every user should see 2 remote tiles with decoded video frames.
  for (const [i, page] of pages.entries()) {
    const ok = await page
      .waitForFunction(() => {
        const remote = [...document.querySelectorAll('.tile:not(.local) video')];
        return remote.length === 2 && remote.every((v) => v.videoWidth > 0);
      }, null, { timeout: 20000 })
      .then(() => true, () => false);
    check(ok, `${names[i]} receives video from the 2 other participants`);
    const transportOk = await page.waitForFunction(async () => {
      const peers = window.testPeers;
      if (peers.length !== 2) return false;
      for (const pc of peers) {
        if (!pc.localDescription?.sdp.includes("a=fingerprint:") ||
            !pc.remoteDescription?.sdp.includes("a=fingerprint:")) return false;
        const reports = [...(await pc.getStats()).values()];
        if (!reports.some((r) => r.type === "transport" && r.dtlsState === "connected")) return false;
        if (!reports.some((r) => r.type === "inbound-rtp" && r.kind === "audio" && r.packetsReceived > 0)) {
          return false;
        }
      }
      return true;
    }, null, { timeout: 10000 }).then(() => true, () => false);
    check(transportOk, `${names[i]} has DTLS and receives audio packets from both peers`);
  }

  // Stats panels fill in once a few getStats() rounds have run.
  const page = pages[0];
  const statsOk = await page
    .waitForFunction(() => [...document.querySelectorAll(".tile:not(.local) .stats")]
      .every((s) => /send \d+x\d+ \d+fps \d+ kbps/.test(s.textContent)), null, { timeout: 15000 })
    .then(() => true, () => false);
  const stats = await page.$$eval(".tile:not(.local) .stats", (els) => els.map((e) => e.textContent));
  check(statsOk, "QoS stats are measured (bitrate, resolution, fps)");
  console.log(stats[0].replace(/^/gm, "      "));

  const paths = stats.map((s) => s.match(/path (\w+)/)?.[1]);
  if (LAN || RELAY) {
    const expected = LAN ? "host" : "relay";
    check(paths.length === 2 && paths.every((type) => type === expected), `ICE paths: ${paths.join(", ")}`);
  }

  const levels = await page.$$eval(".badge", (els) => els.map((e) => e.textContent).filter(Boolean));
  check(levels.length === 2 && levels.every((l) => l === "good"), `congestion level on a clean network: ${levels.join(", ")}`);

  // Chat over the DataChannel reaches the other participants.
  await pages[1].fill("#chatInput", "hello from e2e");
  await pages[1].click("#chatForm button");
  for (const p of [pages[0], pages[2]]) {
    const ok = await p.waitForFunction(() => document.querySelector("#chatLog").textContent.includes("hello from e2e"),
      null, { timeout: 5000 }).then(() => true, () => false);
    check(ok, "chat message delivered over DataChannel");
  }

  // Leaving updates the others.
  await pages[2].click("#hangupBtn");
  const leftOk = await page.waitForFunction(() => document.querySelectorAll(".tile:not(.local)").length === 1,
    null, { timeout: 5000 }).then(() => true, () => false);
  check(leftOk, "hang up removes the participant for the others");

  // Wait for a fresh stats round with numbers before the screenshot.
  await pages[1].waitForFunction(() => /\d+ kbps loss/.test(document.querySelector(".tile:not(.local) .stats")?.textContent),
    null, { timeout: 5000 }).catch(() => {});
  if (!LAN && process.env.SAVE_SCREENSHOTS === "1") {
    fs.mkdirSync("docs", { recursive: true });
    await pages[1].screenshot({ path: "docs/screenshot-call.png" });
    console.log("Screenshot saved to docs/screenshot-call.png");
  }
  await pages[1].click("#hangupBtn");
  await page.waitForFunction(() => document.querySelectorAll(".tile:not(.local)").length === 0);
  await page.click("#hangupBtn");
  for (const p of pages) {
    check(await p.evaluate(() => window.testPeers.every((pc) => pc.connectionState === "closed")),
      "hangup closes all peer connections");
  }
  if (LAN) {
    await page.fill("#roomName", invite);
    await page.click("#joinForm button");
    await page.waitForFunction(() => document.querySelector("#lobbyError").textContent.includes("Invalid"));
    check(await page.isHidden("#callView") && await page.evaluate(() => window.mediaRequests === 1),
      "empty room revokes invitation without reopening camera or microphone");
  }
} finally {
  try {
    await browser?.close();
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
