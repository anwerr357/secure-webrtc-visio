// LAN mode is opt-in. Never guess a network interface or fall back to HTTP.
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const privateNetworks = new BlockList();
privateNetworks.addSubnet("10.0.0.0", 8);
privateNetworks.addSubnet("172.16.0.0", 12);
privateNetworks.addSubnet("192.168.0.0", 16);

export function assertPrivateIp(ip) {
  if (!isIPv4(ip) || !privateNetworks.check(ip)) {
    throw new Error("LAN_IP must be a private IPv4 address (RFC 1918)");
  }
}

export function lanPolicy(ip, port, interfaces) {
  assertPrivateIp(ip);
  const nic = Object.values(interfaces ?? networkInterfaces()).flat()
    .find((addr) => !addr.internal && addr.family === "IPv4" && addr.address === ip);
  if (!nic?.cidr) throw new Error("LAN_IP must be assigned to a local network interface");
  const prefix = Number(nic.cidr.split("/")[1]);
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 32) throw new Error("Invalid LAN subnet");
  const subnet = new BlockList();
  subnet.addSubnet(ip, prefix);
  const origin = new URL(`https://${ip}:${port}`);
  return {
    ip,
    origin: origin.origin,
    accepts(req, websocket = false) {
      const remote = req.socket.remoteAddress;
      return req.socket.encrypted === true && isIPv4(remote) &&
        privateNetworks.check(remote) && subnet.check(remote) &&
        req.headers.host === origin.host &&
        (req.headers.origin === origin.origin || (!websocket && req.headers.origin === undefined));
    },
  };
}

export function lanTls(dir, ip) {
  const cert = readFileSync(join(dir, "cert.pem"));
  const key = readFileSync(join(dir, "key.pem"));
  const leaf = new X509Certificate(cert);
  const ca = new X509Certificate(readFileSync(join(dir, "ca.pem")));
  const now = Date.now();
  const valid = (x) => now >= Date.parse(x.validFrom) && now < Date.parse(x.validTo);
  if (!valid(ca) || !valid(leaf) || !ca.ca || leaf.ca || !leaf.checkIP(ip) ||
      !leaf.checkIssued(ca) || !leaf.verify(ca.publicKey)) {
    throw new Error("Invalid LAN certificate. Run npm run certs -- --lan with the correct LAN_IP.");
  }
  // https.createServer also checks that the private key matches the certificate.
  return { cert, key, minVersion: "TLSv1.2" };
}
