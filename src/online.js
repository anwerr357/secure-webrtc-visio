// A single persistent Node instance behind a trusted HTTPS reverse proxy.
// The proxy must preserve Host, overwrite X-Forwarded-Proto and X-Forwarded-For,
// and support WebSocket upgrades. Node only listens on loopback in this mode.
export function onlinePolicy(env) {
  function origin(value) {
    const url = new URL(value);
    if (url.protocol !== "https:" || value !== url.origin) throw new Error("Expected an HTTPS origin");
    return url;
  }
  const backend = origin(env.BACKEND_ORIGIN);
  const frontend = origin(env.FRONTEND_ORIGIN ?? backend.origin);
  if (!env.JWT_SECRET || Buffer.byteLength(env.JWT_SECRET) < 32) throw new Error("Set a dedicated JWT_SECRET");
  if (env.ALLOW_REGISTRATION !== undefined && env.ALLOW_REGISTRATION !== "0") throw new Error("Online mode forbids open registration; use REGISTRATION_CODES");
  if (env.TURN_URLS && (!env.TURN_SECRET || Buffer.byteLength(env.TURN_SECRET) < 32)) {
    throw new Error("Set a dedicated TURN_SECRET");
  }
  return {
    origin: backend.origin,
    frontend: frontend.origin,
    accepts(req, websocket = false) {
      const { host, origin, "x-forwarded-proto": proto } = req.headers;
      return host === backend.host && proto === "https" &&
        (origin === frontend.origin || (!websocket && origin === undefined));
    },
  };
}

export function onlineAccess(online) {
  return (req, res, next) => {
    if (!online.accepts(req)) return res.sendStatus(403);
    res.vary("Origin");
    if (req.headers.origin) res.set("Access-Control-Allow-Origin", online.frontend);
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Methods", "GET, POST");
      res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
      return res.sendStatus(204);
    }
    next();
  };
}
