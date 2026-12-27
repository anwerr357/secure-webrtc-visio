#!/usr/bin/env bash
# Issue a server certificate for one LAN IP. The CA signing key is never
# placed in the web project, Docker mount or the files shared with clients.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
ip=${LAN_IP:?Set LAN_IP to a private IPv4 address}
node --input-type=module -e 'import {assertPrivateIp} from "./src/lan.js"; assertPrivateIp(process.env.LAN_IP)'
root="${HOME}/.local/share/secure-visio/ca"
out="${CERT_DIR:-certs/lan}"
mkdir -p "$root" "$out"
chmod 700 "$root"
tmp=$(mktemp -d "$out/.issue.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
if [[ ! -e "$root/ca.key" && ! -e "$root/ca.pem" ]]; then
  openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 365 -subj "/CN=Secure Visio LAN CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -keyout "$root/ca.key" -out "$root/ca.pem"
fi
if [[ ! -f "$root/ca.key" || ! -f "$root/ca.pem" ]]; then
  echo "Incomplete CA in $root; restore the pair before issuing a certificate." >&2
  exit 1
fi
openssl req -new -newkey rsa:2048 -nodes -sha256 -subj "/CN=Secure Visio LAN" \
  -keyout "$tmp/key.pem" -out "$tmp/request.csr"
cat > "$tmp/extensions" <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:$ip
EXT
openssl x509 -req -in "$tmp/request.csr" -CA "$root/ca.pem" -CAkey "$root/ca.key" \
  -set_serial "0x$(openssl rand -hex 16)" -days 90 -sha256 -extfile "$tmp/extensions" -out "$tmp/cert.pem"
openssl verify -CAfile "$root/ca.pem" -purpose sslserver -verify_ip "$ip" "$tmp/cert.pem"
cp "$root/ca.pem" "$tmp/ca.pem"
for name in cert.pem key.pem ca.pem; do mv "$tmp/$name" "$out/$name"; done
echo "Only share $out/ca.pem. Verify its SHA-256 fingerprint in person:"
openssl x509 -in "$out/ca.pem" -noout -fingerprint -sha256
