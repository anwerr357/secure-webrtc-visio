import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { lanTls } from "../src/lan.js";

// Chrome on Linux uses an existing ~/.pki/nssdb even on recent versions.
// Keep the test CA out of the user's shared store and keep TLS checks enabled.
export function lanBrowserEnv(tmp, certDir, ip, run = execFileSync) {
  lanTls(certDir, ip);
  const home = join(tmp, "chrome-home");
  const db = join(home, ".pki", "nssdb");
  mkdirSync(db, { recursive: true, mode: 0o700 });
  const env = {
    ...process.env,
    HOME: home,
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
  };
  const certutil = (...args) => run("certutil", ["-d", "sql:" + db, ...args], { env });
  try {
    certutil("-N", "--empty-password");
    certutil("-A", "-t", "C,,", "-n", "Secure Visio LAN CA", "-i", resolve(certDir, "ca.pem"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error("LAN E2E requires certutil on Linux. On Ubuntu: sudo apt install libnss3-tools");
  }
  return env;
}
