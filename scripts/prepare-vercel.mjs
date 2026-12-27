// Build in a new directory, never upload the source checkout or its secrets.
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function prepare(origin, root = process.cwd()) {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || !url.hostname.includes(".") ||
      url.hostname.endsWith(".local") || /^[0-9.]+$/.test(url.hostname)) {
    throw new Error("Use the HTTPS backend origin only, e.g. https://api.example.org");
  }
  // Never overwrite a previous deployment or reuse a linked project.
  const output = mkdtempSync(resolve(root, "dist-vercel-"));
  const dest = join(output, "public");
  mkdirSync(join(dest, "js"), { recursive: true });
  const files = ["index.html", "style.css", "js/api.js", "js/call.js", "js/main.js",
    "js/qos.js", "js/signaling.js", "js/stats.js"];
  for (const name of files) {
    const source = join(process.cwd(), "public", name);
    if (!lstatSync(source).isFile()) throw new Error("Unexpected file: " + name);
    copyFileSync(source, join(dest, name));
  }
  writeFileSync(join(dest, "js/endpoint.js"), "export const backend = " + JSON.stringify(origin) + ";\n");
  const csp = [
    "default-src 'self'", "script-src 'self'", "style-src 'self'",
    "connect-src " + origin + " wss://" + url.host,
    "media-src 'self' blob:", "img-src 'self' data:", "frame-ancestors 'none'",
    "base-uri 'none'", "form-action 'none'", "object-src 'none'",
  ].join("; ");
  const headers = {
    "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(self), microphone=(self), display-capture=(self)",
  };
  const config = {
    framework: null, outputDirectory: "public", buildCommand: null,
    headers: [{ source: "/(.*)", headers: Object.entries(headers).map(([key, value]) => ({ key, value })) }],
  };
  writeFileSync(join(output, "vercel.json"), JSON.stringify(config, null, 2) + "\n");
  return output;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.env.BACKEND_ORIGIN) throw new Error("Set BACKEND_ORIGIN to your public HTTPS backend URL.");
  console.log(prepare(process.env.BACKEND_ORIGIN));
}
