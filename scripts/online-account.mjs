import { createAuth } from "../src/auth.js";
import { onlinePolicy } from "../src/online.js";
import { text } from "node:stream/consumers";

const online = onlinePolicy(process.env);
const username = process.argv[2];
if (!username || process.stdin.isTTY) throw new Error("Provide the username and pipe the password on stdin");
const password = (await text(process.stdin)).replace(/\r?\n$/, "");
const auth = createAuth({
  online, jwtSecret: process.env.JWT_SECRET, allowRegistration: false,
  usersFile: process.env.USERS_FILE || "data/online-users.json",
});
await auth.register(username, password);
console.log("Account created. Restart the online server to load it.");
