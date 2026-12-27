import { test } from "node:test";
import assert from "node:assert/strict";
import { validRelay } from "../src/protocol.js";

const relay = (type, data) => ({ type, data, to: "peer-id" });

test("accepts offer, answer and ICE messages shaped like browser toJSON output", () => {
  for (const type of ["offer", "answer"]) {
    assert.ok(validRelay(relay(type, { type, sdp: "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n" })));
  }
  const candidate = "candidate:1 1 udp 2122260223 192.168.1.9 53240 typ host";
  assert.ok(validRelay(relay("ice", { candidate, sdpMid: "0", sdpMLineIndex: 0, usernameFragment: "abcd" })));
  assert.ok(validRelay(relay("ice", { candidate, sdpMid: null, sdpMLineIndex: 1 })));
  assert.ok(validRelay(relay("ice", { candidate: "", sdpMid: null, sdpMLineIndex: null })));
});

test("rejects malformed signaling envelopes and untrusted sender metadata", () => {
  const offer = relay("offer", { type: "offer", sdp: "v=0\r\n" });
  for (const msg of [
    { ...offer, from: "other" }, { ...offer, to: null },
    relay("offer", { type: "answer", sdp: "v=0\r\n" }),
    relay("offer", { type: "offer", sdp: "not SDP" }),
    relay("answer", { type: "answer", sdp: "v=0\r\n" + "x".repeat(61500) }),
    relay("offer", []), relay("ice", null), relay("ice", { candidate: 42 }),
    relay("ice", { candidate: "candidate:1 1 udp" }),
    relay("ice", { candidate: "candidate:1 1 udp", sdpMLineIndex: -1 }),
    relay("ice", { candidate: "candidate:1 1 udp", sdpMid: "0\r\n" }),
  ]) assert.equal(validRelay(msg), false);
});
