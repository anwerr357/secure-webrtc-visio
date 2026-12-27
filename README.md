# Secure Visio: secure WebRTC video conferencing over IP

Video conferencing in the browser built on WebRTC, with our own WebSocket
signaling server, RTP/SRTP media transport, authentication and encryption,
live QoS monitoring and automatic congestion detection and adaptation.

French documentation: [technical report](docs/rapport.md) · [two-device validation checklist](docs/validation-lan.md).

![Call with QoS stats](docs/screenshot-call.png)

## Features

| Area | What is implemented |
|---|---|
| Media | Camera + microphone (`getUserMedia`), echo cancellation, mute, camera off, screen sharing (`replaceTrack`, no renegotiation) |
| Calls | Rooms of up to 6 people, mesh topology (one `RTCPeerConnection` per participant) |
| Signaling | Custom JSON protocol over WebSocket: `auth`, `create` (LAN), `join`, `leave`, `offer`, `answer`, `ice` |
| NAT traversal | STUN + our own TURN server (coturn) with short-lived HMAC credentials |
| Security | Login with scrypt-hashed passwords, JWT, authenticated WSS, LAN invitation codes, room isolation, input validation, rate limiting, CSP and security headers, DTLS-SRTP media |
| QoS | Per-participant live stats from `getStats()`: RTT, loss, jitter, bitrate, resolution, fps, network path |
| Congestion | 3 levels (good / degraded / congested) with hysteresis; caps bitrate, resolution and framerate per link with `setParameters()` |
| Chat | Peer-to-peer text chat over an `RTCDataChannel` |

## Architecture

```
 Browser A                        Server (Node.js)                    Browser B
 ┌──────────────┐  HTTPS  ┌────────────────────────────┐  HTTPS  ┌──────────────┐
 │ login form   │────────▶│ /api/login  /api/register  │◀────────│              │
 │              │         │ /api/ice (TURN credentials)│         │              │
 │ signaling.js │◀═══════▶│ /ws  signaling (rooms,     │◀═══════▶│ signaling.js │
 │              │   WSS   │     offer/answer/ice relay)│   WSS   │              │
 │ call.js      │         └────────────────────────────┘         │ call.js      │
 │ RTCPeerConn. │◀═══════════ SRTP media + DataChannel ═════════▶│ RTCPeerConn. │
 └──────────────┘    direct (host/srflx) or via coturn (relay)   └──────────────┘
```

The server never sees audio or video: it only relays signaling messages
between authenticated members of the same room.

| File | Role |
|---|---|
| `server.js` | Reads environment config, starts the server |
| `src/lan.js` | Private IPv4, subnet, HTTPS/WSS origin and certificate checks |
| `src/app.js` | Express app, security headers, HTTP/HTTPS server |
| `src/auth.js` | Accounts (scrypt), JWT, login rate limiting |
| `src/turn.js` | ICE server list with HMAC TURN credentials |
| `src/signaling.js` | WebSocket rooms and message relay |
| `src/protocol.js` | SDP and ICE message envelope validation |
| `public/js/main.js` | Page flow and UI |
| `public/js/call.js` | Peer connections, mesh, chat, controls, adaptation |
| `public/js/stats.js` | Reads metrics from `getStats()` |
| `public/js/qos.js` | Congestion classification and controller (pure, unit tested) |

## Run it

Requirements: Node.js 20+, a browser, OpenSSL for LAN certificates. Docker for TURN.
The in-memory LAN tests need Node.js 22.6+ (Node 24 recommended).

```bash
npm install
npm start            # loopback only; HTTPS if certs/cert.pem and key.pem exist
```

Open the printed URL in two browser windows, create two accounts and join
the same room. This local mode is not the private LAN mode. To run a local
HTTP demo even if development certificates already exist, use
`CERT_DIR=./no-local-cert npm start` (loopback only).

### On a LAN (two machines)

Use a trusted private network. On the host, pick the IPv4 address of your
Wi-Fi or Ethernet interface, not Docker, a VPN or loopback. Example on Linux:

```bash
ip -4 -br addr
export LAN_IP=192.168.1.10  # replace with the host address
npm run certs -- --lan     # first setup, IP change or certificate renewal
npm run lan                # https://192.168.1.10:3000 in this example
```

1. Transfer **only `certs/lan/ca.pem`** to the other device via a trusted
   channel. On each device, compare the SHA-256 fingerprint below with the
   one displayed on the host, in person. Stop on a mismatch.

   ```bash
   openssl x509 -in ca.pem -noout -fingerprint -sha256
   ```

2. On both devices, trust that verified CA in the browser's certificate store
   for website identification, preferably in a dedicated test profile. A CA
   is a trust anchor: install it only on devices you control and remove it
   after the test. **Never share** `certs/lan/key.pem` or
   `~/.local/share/secure-visio/ca/ca.key`. Never bypass a certificate warning.
   The CA lasts 365 days and the server certificate 90 days.
3. Open the exact HTTPS URL printed by the server on both devices. Create
   separate accounts. Select **Create private call** on the first device,
   then send the invitation privately to the second. Paste the code and
   click **Join**. Grant camera and microphone access only after admission.
4. Check video, audio, chat and `path host`. Try a wrong code: it should
   leave the user in the lobby without a media prompt. After everyone hangs
   up, reusing the old code must fail.

LAN mode listens only on the selected IPv4 and checks the peer subnet,
Host and browser Origin on HTTPS/WSS. The JWT is bound to the service origin
and the signaling session ends at expiry (2 hours). If no JWT_SECRET is set,
a fresh random key is used on each startup. A valid account and a random
128-bit invitation are both required. Registration is open by default. After
creating the accounts, stop the server and run `ALLOW_REGISTRATION=0 npm run lan`
to block new registrations while preserving existing accounts. Separate accounts
are required in the same LAN call. Anyone with an account and the code can
join while the room exists. The code is not an identity check and the server
must be trusted for signaling. Sign out closes the connection and clears the
local session; it does not revoke an already issued JWT.

There is no external STUN or TURN in this mode. If video fails, check that
the Wi-Fi does not isolate clients and that the firewall allows TCP 3000
from the local subnet and direct WebRTC traffic between devices. The subnet
check covers the server, not every possible browser ICE interface. Do not
forward the service port to the Internet.

### Temporary demo (Linux x86-64, no hosting account)

Run `npm run demo:install` once to install the checksum-verified tunnel binary
locally. `npm run demo` exposes a temporary public URL and prints two private,
in-memory credentials plus two single-use registration codes. Stop with Ctrl+C. See [the demo guide](docs/deploiement.md).
No TURN relay is included. The LAN server and its accounts are separate.

### Online demo (Vercel frontend + one persistent Node server)

See [deployment instructions](docs/deploiement.md). Never deploy the full
checkout or the LAN certificates. The online mode uses a separate account file.

### With TURN (Docker)

Separate development mode, not the invitation-only LAN configuration.

```bash
cp .env.example .env # set JWT_SECRET, TURN_SECRET, PUBLIC_IP (LAN IP)
                     # LAN demo: also TURN_ALLOWED_PEER_IP=<PUBLIC_IP>
npm run certs
docker compose up -d --build
```

Tick "Force TURN relay" in the lobby to prove media goes through coturn.

## Tests

```bash
npm test             # full suite, includes loopback TCP integration tests
npm run test:lan     # in-memory HTTPS/WSS, protocol, client lifecycle and QoS, no listening port
LAN=1 npm run e2e    # requires LAN_IP, the LAN certificates and certutil on Linux
npm run e2e          # 3 headless Chrome users: video, stats, chat, hang up
RELAY=1 TURN_SECRET=... TURN_URLS=turn:<ip>:3478 npm run e2e   # through TURN
npm run congestion   # Docker: adds 15% loss on a TURN container, checks
                     # detection, bitrate cap and recovery
```

On Ubuntu, install `libnss3-tools` for the LAN test. After verifying the CA
fingerprint as described above, run the test as your normal user. On Linux,
the test imports the LAN CA only into a temporary Chrome trust store. It does
not disable TLS validation or change your regular browser profile. On other
platforms Chrome must already trust the CA.

The browser checks inspect DTLS and inbound audio packets on actual call
connections. The Chrome test uses simulated devices on one host, not two
physical devices. Screenshots are opt-in with `SAVE_SCREENSHOTS=1` for the
non-LAN demos. Never include live invitation codes or credentials in evidence.

Manual network degradation on Linux:

```bash
sudo scripts/netem.sh lo loss 10%
sudo scripts/netem.sh lo delay 300ms 50ms
sudo scripts/netem.sh lo clear
```

## Historical results (TURN, not LAN)

From an earlier `npm run congestion` run (2 users relayed through coturn, 15% loss added). These measurements have not been repeated for the current LAN build:

| Phase | Level | Video sent | Bitrate |
|---|---|---|---|
| Clean network | good | 640x360, 20 fps | 313 kbps |
| 15% packet loss | congested (detected in ~2 s) | 240x135, 15 fps | 89 kbps |
| Loss removed | degraded, then good | 640x360, 20 fps | 322 kbps |

See [ROADMAP.md](ROADMAP.md) for how the project was built step by step.
