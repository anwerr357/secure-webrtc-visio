#!/usr/bin/env bash
# Self-signed certificate for HTTPS/WSS during development and LAN demos.
# Browsers only allow camera access on https:// (or localhost), so another
# machine on the LAN needs HTTPS. Use --lan for a verifiable LAN certificate.
#
#   scripts/gen-certs.sh           always create a new certificate
#   scripts/gen-certs.sh --auto    only if missing, or if this machine's IP
#                                  addresses changed (new Wi-Fi network)
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${1:-}" == "--lan" ]]; then exec bash scripts/lan-certs.sh; fi
umask 077
mkdir -p certs
if [[ ! -w certs ]]; then
  echo "certs/ is not writable (probably created by Docker as root). Fix: sudo rm -r certs" >&2
  exit 1
fi

# Every IPv4 address of this machine (Wi-Fi, Ethernet...), so the certificate
# stays valid whichever network interface the other laptop reaches.
IPS=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+(\.[0-9]+){3}$' || true)

if [[ "${1:-}" == "--auto" && -f certs/cert.pem && -f certs/key.pem ]]; then
  SAN=$(openssl x509 -in certs/cert.pem -noout -ext subjectAltName 2>/dev/null || true)
  missing=0
  for ip in $IPS; do grep -q "IP Address:$ip\b" <<<"$SAN" || missing=1; done
  if [[ $missing == 0 ]]; then exit 0; fi
  echo "IP addresses changed: regenerating the certificate"
fi

SAN_LIST="DNS:localhost,IP:127.0.0.1"
for ip in $IPS; do SAN_LIST+=",IP:$ip"; done

openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
  -keyout certs/key.pem -out certs/cert.pem \
  -subj "/CN=secure-visio" -addext "subjectAltName=$SAN_LIST" 2>/dev/null
chmod 600 certs/key.pem
echo "Created certs/cert.pem and certs/key.pem for: localhost $(echo $IPS)"
