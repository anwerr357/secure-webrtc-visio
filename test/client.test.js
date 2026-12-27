import { test } from "node:test";
import assert from "node:assert/strict";
import { Call } from "../public/js/call.js";
import { Signaling } from "../public/js/signaling.js";

test("a rejected invitation does not resolve admission", async (t) => {
  const signal = new Signaling();
  const sent = [];
  t.mock.method(signal, "send", (type, payload) => sent.push({ type, payload }));
  signal.ws = { readyState: 1 };
  const joining = signal.join("demo");
  assert.deepEqual(sent, [{ type: "join", payload: { room: "demo" } }]);
  signal.pending.reject(new Error("Invalid or expired invitation"));
  await assert.rejects(joining, /Invalid or expired invitation/);
  assert.equal(signal.pending, null);
});

for (const late of [false, true]) {
  test(`hangup stops audio and video even if permission arrives ${late ? "late" : "on time"}`, async (t) => {
    const audio = { stop: t.mock.fn() };
    const video = { stop: t.mock.fn() };
    const stream = { getVideoTracks: () => [video], getTracks: () => [audio, video] };
    let grant;
    const media = new Promise((resolve) => { grant = resolve; });
    const signaling = new Signaling();
    const send = t.mock.method(signaling, "send", () => {});
    const call = new Call({ signaling, media, peers: [], iceServers: [], ui: {} });
    if (late) call.hangup();
    grant(stream);
    await call.ready;
    if (!late) call.hangup();
    assert.deepEqual(send.mock.calls[0].arguments, ["leave"]);
    assert.equal(audio.stop.mock.callCount(), 1);
    assert.equal(video.stop.mock.callCount(), 1);
  });
}
