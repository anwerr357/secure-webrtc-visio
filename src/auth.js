// Authentication: user accounts, password hashing and JWT tokens.
//
// Passwords are never stored: we keep a random salt and the scrypt hash of
// (salt + password). scrypt is deliberately slow, which makes brute-forcing a
// stolen users.json expensive. It ships with Node, so no extra dependency.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import express from "express";
import jwt from "jsonwebtoken";

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const MIN_PASSWORD = 8;
const TOKEN_TTL = "2h";
const scrypt = promisify(crypto.scrypt);

export function createAuth({ jwtSecret, usersFile, lan, online, allowRegistration = true, registrationCodes = [] }) {
  const audience = () => lan?.origin ?? online?.origin ?? "secure-visio";
  const users = usersFile === null ? {} : loadUsers(usersFile);

  const digest = (code) => crypto.createHash("sha256").update(code).digest("hex");
  const validCodes = new Set(registrationCodes.map((code) => {
    if (!online || !/^[a-f0-9]{32}$/.test(code)) throw new Error("Invalid registration code configuration");
    return digest(code);
  }));
  // A restart must not reactivate codes already used on a persistent server.
  for (const record of Object.values(users)) validCodes.delete(record.registrationDigest);
  const openRegistration = allowRegistration && !online;
  const invitationRequired = validCodes.size > 0;

  // The same scrypt work is done for unknown usernames and wrong passwords.
  const dummySalt = crypto.randomBytes(16);
  const dummyHash = crypto.randomBytes(64);

  function issueToken(username) {
    return jwt.sign({ sub: username }, jwtSecret, { expiresIn: TOKEN_TTL, audience: audience() });
  }

  async function register(username, password, registrationDigest) {
    const ensureAvailable = () => {
      if (registrationDigest && !validCodes.has(registrationDigest)) {
        throw new AuthError(403, "Invalid or already used registration code");
      }
    };
    ensureAvailable();
    if (typeof username !== "string" || !USERNAME_RE.test(username)) {
      throw new AuthError(400, "Username: 3-20 letters, digits or _");
    }
    if (typeof password !== "string" || password.length < MIN_PASSWORD || password.length > 256) {
      throw new AuthError(400, `Password: ${MIN_PASSWORD}-256 characters`);
    }
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(password, salt, 64);
    // Check after the await so concurrent requests cannot replace an account.
    if (Object.hasOwn(users, username) || Object.hasOwn(Object.prototype, username)) {
      throw new AuthError(409, "Username already taken");
    }
    // Recheck after scrypt. Saving and consuming the code are synchronous.
    ensureAvailable();
    const next = { ...users, [username]: {
      salt: salt.toString("hex"), hash: hash.toString("hex"),
      ...(registrationDigest && { registrationDigest }),
    } };
    if (usersFile !== null) saveUsers(usersFile, next);
    users[username] = next[username];
    validCodes.delete(registrationDigest);
    return issueToken(username);
  }

  async function login(username, password) {
    const record = typeof username === "string" && Object.hasOwn(users, username) && users[username];
    const fail = new AuthError(401, "Invalid username or password");
    if (typeof password !== "string" || password.length > 256) throw fail;
    const expected = record ? Buffer.from(record.hash, "hex") : dummyHash;
    const salt = record ? Buffer.from(record.salt, "hex") : dummySalt;
    const actual = await scrypt(password, salt, 64);
    if (!crypto.timingSafeEqual(expected, actual) || !record) throw fail;
    return issueToken(username);
  }

  function verifySession(token) {
    try {
      const { sub, exp } = jwt.verify(token, jwtSecret, { algorithms: ["HS256"], audience: audience() });
      if (typeof sub !== "string" || !Number.isInteger(exp) || !Object.hasOwn(users, sub)) return null;
      return { user: sub, expiresAt: exp * 1000 };
    } catch {
      return null;
    }
  }

  // Express middleware for routes that need a logged-in user.
  function requireAuth(req, res, next) {
    const header = req.get("authorization") ?? "";
    const user = verifySession(header.replace(/^Bearer /, ""))?.user;
    if (!user) return res.status(401).json({ error: "Not authenticated" });
    req.user = user;
    next();
  }

  const router = express.Router();
  const limiter = rateLimit({ max: 10, windowMs: 60_000 });

  router.get("/config", (req, res) => res.json({
    allowRegistration: openRegistration || validCodes.size > 0,
    ...(invitationRequired && validCodes.size > 0 && { registrationCodeRequired: true }),
  }));
  router.post("/register", limiter, async (req, res) => {
    if (!openRegistration && !invitationRequired) return res.status(403).json({ error: "Registration is closed" });
    const { username, password, registrationCode } = req.body ?? {};
    try {
      let codeHash;
      if (invitationRequired) {
        if (typeof registrationCode !== "string" || !/^[a-f0-9]{32}$/.test(registrationCode)) {
          throw new AuthError(403, "Invalid or already used registration code");
        }
        codeHash = digest(registrationCode);
      }
      res.status(201).json({ token: await register(username, password, codeHash), user: username });
    } catch (err) {
      sendError(res, err);
    }
  });

  router.post("/login", limiter, async (req, res) => {
    const { username, password } = req.body ?? {};
    try {
      res.json({ token: await login(username, password), user: username });
    } catch (err) {
      sendError(res, err);
    }
  });

  return { router, requireAuth, verifySession, register };
}

class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendError(res, err) {
  if (err instanceof AuthError) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: "Server error" });
}

// Fixed-window limiter per IP: slows down password guessing on the auth routes.
function rateLimit({ max, windowMs }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const entry = hits.get(req.ip);
    if (!entry || now > entry.reset) {
      hits.set(req.ip, { count: 1, reset: now + windowMs });
      return next();
    }
    if (++entry.count > max) {
      return res.status(429).json({ error: "Too many attempts, try again later" });
    }
    next();
  };
}

function loadUsers(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
  const users = JSON.parse(raw);
  if (!users || typeof users !== "object" || Array.isArray(users) ||
      Object.entries(users).some(([name, record]) =>
        !USERNAME_RE.test(name) || !/^[a-f0-9]{32}$/.test(record?.salt) ||
        !/^[a-f0-9]{128}$/.test(record?.hash) ||
        (record.registrationDigest !== undefined && !/^[a-f0-9]{64}$/.test(record.registrationDigest)))) {
    throw new Error("Invalid accounts file; refusing to overwrite it");
  }
  return users;
}

function saveUsers(file, users) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(users, null, 2), { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, file);
  } catch (err) {
    fs.rmSync(temp, { force: true });
    throw err;
  }
}
