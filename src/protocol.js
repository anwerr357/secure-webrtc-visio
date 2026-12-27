// Validate the application envelope, not the full SDP grammar. The browser
// remains responsible for interpreting SDP and ICE and negotiating DTLS.
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const only = (value, keys) => isRecord(value) && Object.keys(value).every((key) => keys.includes(key));
const singleLine = (value, max) => typeof value === "string" && value.length > 0 &&
  value.length <= max && !/[\0\r\n]/.test(value);

export function validRelay(msg) {
  if (!only(msg, ["type", "to", "data"]) || typeof msg.to !== "string") return false;
  const { type, data } = msg;
  if (type === "offer" || type === "answer") {
    return only(data, ["type", "sdp"]) && data.type === type &&
      typeof data.sdp === "string" && /^v=0\r?\n/.test(data.sdp) &&
      data.sdp.length <= 60 * 1024 && !data.sdp.includes("\0");
  }
  if (type !== "ice" || !only(data, ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"])) {
    return false;
  }
  const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = data;
  // An empty candidate signals end-of-candidates. A non-empty one needs a
  // media section identifier, supplied as a MID or an m-line index.
  return (candidate === "" || (singleLine(candidate, 4096) && /^candidate:\S+\s/.test(candidate))) &&
    (sdpMid == null || singleLine(sdpMid, 256)) &&
    (sdpMLineIndex == null || (Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0 && sdpMLineIndex <= 65535)) &&
    (usernameFragment == null || singleLine(usernameFragment, 256)) &&
    (candidate === "" || sdpMid != null || sdpMLineIndex != null);
}
