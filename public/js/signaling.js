// Client side of the signaling protocol (see src/signaling.js on the server).

import { backend } from "./endpoint.js";

export class Signaling {
  constructor() {
    this.handlers = new Map();
  }

  // Opens the WebSocket and authenticates with the JWT as first message.
  // Resolves with our peer id once the server says "welcome".
  connect(token) {
    // wss:// when the page is on https:// so signaling is encrypted too.
    const url = new URL("/ws", backend || location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    this.ws = new WebSocket(url);

    return new Promise((resolve, reject) => {
      this.ws.onopen = () => this.send("auth", { token });
      this.ws.onclose = (e) => {
        reject(new Error(e.reason || "Connection closed"));
        this.pending?.reject(new Error(e.reason || "Connection closed"));
        this.emit("closed", { reason: e.reason });
      };
      this.ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === "welcome") resolve(msg);
        if (this.pending && ["joined", "error"].includes(msg.type)) {
          if (msg.type === "joined") this.pending.resolve(msg);
          else this.pending.reject(new Error(msg.message));
          return;
        }
        this.emit(msg.type, msg);
      };
    });
  }

  // Wait for admission before requesting camera/mic. A timeout closes the
  // socket so a late acknowledgement cannot silently leave us in a room.
  async join(room) {
    if (this.pending || this.ws.readyState !== WebSocket.OPEN) throw new Error("Not ready to join");
    const timer = setTimeout(() => this.close(), 10000);
    try {
      return await new Promise((resolve, reject) => {
        this.pending = { resolve, reject };
        if (room === null) this.send("create");
        else this.send("join", { room });
      });
    } finally {
      clearTimeout(timer);
      this.pending = null;
    }
  }

  on(type, handler) {
    this.handlers.set(type, handler);
  }

  emit(type, msg) {
    this.handlers.get(type)?.(msg);
  }

  send(type, payload = {}) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type, ...payload }));
    }
  }

  close() {
    this.ws?.close();
  }
}
