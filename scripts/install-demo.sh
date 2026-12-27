#!/usr/bin/env bash
# Local, pinned cloudflared binary for the Linux x86-64 demo. No system install.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || { echo "Linux x86-64 uniquement"; exit 1; }
umask 077
dir=.demo-tools
mkdir -p "$dir"
tmp=$(mktemp "$dir/cloudflared.XXXXXX")
trap 'rm -f "$tmp"' EXIT
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  -o "$tmp" https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-linux-amd64
echo "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2  $tmp" | sha256sum --check
chmod 700 "$tmp"
mv -fT "$tmp" "$dir/cloudflared"
echo "Prêt. Lance npm run demo pour ouvrir le lien temporaire."
