// Lets the phone app use this PC. Listens on this PC only; Tailscale carries it to your own devices.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, timingSafeEqual, createHash } = require("node:crypto");
const { spawn, execFile } = require("node:child_process");
const { inside, walk } = require("./tools");

const PORT = 7788;
const TS = [path.join(process.env.ProgramFiles || "", "Tailscale", "tailscale.exe")].find((f) => fs.existsSync(f)) || "tailscale";
const sha = (d) => createHash("sha256").update(d).digest("hex");
const same = (a, b) => { const x = createHash("sha256").update(String(a)).digest(), y = createHash("sha256").update(String(b)).digest(); return timingSafeEqual(x, y); };
// What the phone may do. Nothing that opens windows, picks folders or changes PC settings.
const ALLOWED = new Set(["listChats", "getChat", "newChat", "updateChat", "deleteChat", "send", "stop", "regenerate", "editMessage", "approve", "undo", "files", "readFile"]);

class Bridge {
  constructor({ store, handlers, rootOf, version, appDir, log }) {
    Object.assign(this, { store, handlers, rootOf, version, appDir, log });
    this.clients = new Set(); this.previews = new Map(); this.failures = 0; this.lockedUntil = 0; this.error = null;
  }
  auth() {
    let a = this.store.read("phone.json", null);
    if (!a?.token) { a = { token: randomBytes(24).toString("base64url") }; this.store.write("phone.json", a); }
    return a.token;
  }
  reset() { this.store.write("phone.json", { token: randomBytes(24).toString("base64url") }); for (const c of this.clients) c.end(); this.previews.clear(); return this.auth(); }
  broadcast(d) { const line = `data: ${JSON.stringify(d)}\n\n`; for (const c of this.clients) c.write(line); }

  async start(localOnly = false) {
    if (this.srv) return;
    this.srv = http.createServer((q, s) => this.handle(q, s).catch((e) => this.json(s, 500, { error: e.message })));
    this.pre = http.createServer((q, s) => this.preview(q, s));
    const listen = (srv) => new Promise((ok, no) => { srv.once("error", no); srv.listen(0, "127.0.0.1", () => ok(srv.address().port)); });
    this.port = await listen(this.srv); this.prePort = await listen(this.pre);
    this.beat = setInterval(() => { for (const c of this.clients) c.write(": ok\n\n"); }, 20000);
    if (localOnly) { this.address = "127.0.0.1"; this.publicPort = this.port; this.publicPre = this.prePort; return; }
    try {
      this.address = await new Promise((ok, no) => execFile(TS, ["ip", "-4"], { windowsHide: true, timeout: 8000 }, (e, out) => (e || !/^100\./.test(out.trim()) ? no(new Error("Tailscale is not connected. Open Tailscale and sign in, then try again.")) : ok(out.trim().split(/\s/)[0]))));
      this.publicPort = PORT; this.publicPre = PORT + 1;
      // Foreground "serve" ends with this app and leaves no lasting Tailscale settings behind.
      this.serves = [[PORT, this.port], [PORT + 1, this.prePort]].map(([pub, loc]) => {
        const c = spawn(TS, ["serve", `--tcp=${pub}`, `tcp://127.0.0.1:${loc}`], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        let out = ""; const add = (d) => { out = (out + d).slice(-600); };
        c.stdout.on("data", add); c.stderr.on("data", add);
        c.on("error", (e) => { this.error = e.message; });
        c.on("exit", (code) => { if (this.srv && code !== null) this.error = out.trim() || "Tailscale stopped sharing."; });
        return c;
      });
    } catch (e) { await this.stop(); throw e; }
  }
  async stop() {
    clearInterval(this.beat);
    for (const c of this.serves ?? []) c.kill();
    for (const c of this.clients) c.end();
    for (const s of [this.srv, this.pre]) { s?.closeAllConnections?.(); s?.close(); }
    this.srv = this.pre = this.serves = null; this.clients.clear(); this.error = null;
  }
  info() {
    if (!this.srv) return { on: false };
    const url = `http://${this.address}:${this.publicPort}`;
    return { on: true, url, code: Buffer.from(JSON.stringify({ u: url, t: this.auth() })).toString("base64url"), connected: this.clients.size, error: this.error };
  }

  cors(q, s) {
    // Only the phone app's own origin may read answers across origins.
    if (q.headers.origin === "unchained://app") { s.setHeader("Access-Control-Allow-Origin", "unchained://app"); s.setHeader("Access-Control-Allow-Headers", "authorization, content-type"); s.setHeader("Vary", "Origin"); }
  }
  json(s, code, d) { if (s.headersSent) return s.end(); s.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); s.end(JSON.stringify(d)); }
  async handle(q, s) {
    this.cors(q, s);
    const url = new URL(q.url, "http://x");
    if (q.method === "OPTIONS") { s.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST" }); return s.end(); }
    if (q.method === "GET" && !url.pathname.startsWith("/api/")) return this.asset(url.pathname, s);
    if (Date.now() < this.lockedUntil) return this.json(s, 429, { error: "Too many wrong codes. Wait a minute." });
    const token = (q.headers.authorization || "").replace(/^Bearer /, "");
    if (!same(token, this.auth())) { if (++this.failures >= 10) { this.lockedUntil = Date.now() + 60000; this.failures = 0; } return this.json(s, 401, { error: "This phone is not connected to the PC. Scan the code again." }); }
    this.failures = 0;
    if (url.pathname === "/api/hello") return this.json(s, 200, { ok: true, version: this.version, model: this.store.settings.model });
    if (url.pathname === "/api/events") {
      s.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" }); s.write(": ok\n\n");
      this.clients.add(s); q.on("close", () => this.clients.delete(s)); return;
    }
    if (url.pathname === "/api/bundle") return this.json(s, 200, this.bundle());
    if (q.method !== "POST") return this.json(s, 404, { error: "Not found." });
    let size = 0; const parts = [];
    for await (const c of q) { size += c.length; if (size > 40e6) return this.json(s, 413, { error: "That is too large." }); parts.push(c); }
    const body = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
    if (url.pathname === "/api/sync") return this.json(s, 200, { ok: this.sync(body.chats ?? []) });
    if (url.pathname === "/api/preview") {
      const root = this.rootOf(this.store.chats.get(body.id), false), id = randomBytes(16).toString("hex");
      this.previews.set(id, root); if (this.previews.size > 50) this.previews.delete(this.previews.keys().next().value);
      inside(root, body.path);
      return this.json(s, 200, { ok: { port: this.publicPre, path: `/${id}/${String(body.path).split("/").map(encodeURIComponent).join("/")}` } });
    }
    if (url.pathname === "/api/snapshot") return this.json(s, 200, { ok: this.snapshot(body.id) });
    const name = url.pathname.slice("/api/call/".length);
    if (!url.pathname.startsWith("/api/call/") || !ALLOWED.has(name)) return this.json(s, 404, { error: "Not available from the phone." });
    try { this.json(s, 200, { ok: (await this.handlers[name](...(body.args ?? []))) ?? null }); } catch (e) { this.json(s, 200, { error: e.message }); }
  }
  /** Text files of a chat, so the phone can continue it while this PC is off. */
  snapshot(id) {
    const chat = this.store.chats.get(id); let root; try { root = this.rootOf(chat, false); } catch { return []; }
    let total = 0; const out = [];
    for (const f of walk(root)) {
      if (f.size > 200000 || total + f.size > 1e6) continue;
      const d = fs.readFileSync(path.join(root, f.path)); if (d.includes(0)) continue;
      total += f.size; out.push({ path: f.path, content: d.toString("utf8"), base: sha(d) });
    }
    return out;
  }
  files() { return fs.readdirSync(this.appDir).filter((f) => /\.(html|js|css|png|webmanifest)$/.test(f)); }
  asset(p, s) {
    const f = p === "/" ? "index.html" : p.slice(1);
    if (!this.files().includes(f)) { s.writeHead(404); return s.end("Not found"); }
    const type = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", png: "image/png", webmanifest: "application/manifest+json" }[f.split(".").pop()];
    s.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", "X-Frame-Options": f === "frame.html" ? "SAMEORIGIN" : "DENY" }); s.end(fs.readFileSync(path.join(this.appDir, f)));
  }
  /** The phone app updates its own screens from here, so it rarely needs reinstalling. */
  bundle() {
    const files = Object.fromEntries(this.files().map((f) => [f, fs.readFileSync(path.join(this.appDir, f)).toString("base64")]));
    return { version: sha(JSON.stringify(files)).slice(0, 16), files };
  }
  preview(q, s) {
    try {
      const m = decodeURIComponent(new URL(q.url, "http://x").pathname).match(/^\/([0-9a-f]{32})\/(.*)$/), root = m && this.previews.get(m[1]);
      if (!root) throw 0;
      let f = inside(root, m[2] || "."); if (fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
      const type = { html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", mp3: "audio/mpeg", wav: "audio/wav", mp4: "video/mp4", wasm: "application/wasm" }[path.extname(f).slice(1).toLowerCase()] ?? "text/plain; charset=utf-8";
      const d = fs.readFileSync(f); s.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" }); s.end(d);
    } catch { s.writeHead(404); s.end("Not found"); }
  }

  /** Merge chats the phone continued in the cloud. Messages match by id, so repeats are harmless. */
  sync(chats) {
    const ID = /^[0-9a-f-]{36}$/i, results = [];
    for (const c of chats.slice(0, 200)) {
      if (!ID.test(c.id)) continue;
      if ((this.store.deleted ?? []).includes(c.id)) { results.push({ id: c.id, deleted: true }); continue; }
      let chat = this.store.chats.get(c.id);
      if (!chat) chat = this.store.newChat({ id: c.id, title: String(c.title || "Phone chat").slice(0, 60), mode: ["chat", "plan", "build"].includes(c.mode) ? c.mode : "build", created: +c.created || Date.now() });
      const have = new Set(chat.messages.map((m) => m.id)); let added = 0;
      for (const m of c.messages ?? []) {
        if (!ID.test(m.id) || have.has(m.id) || !["user", "assistant"].includes(m.role)) continue;
        chat.messages.push({ id: m.id, ts: +m.ts || Date.now(), role: m.role, content: String(m.content ?? ""), ...(m.shown !== undefined && { shown: String(m.shown) }), ...(m.role === "assistant" && { cloud: true }), ...(Array.isArray(m.images) && { images: m.images.map(String) }) });
        added++;
      }
      const saved = [], kept = [];
      for (const f of c.files ?? []) {
        try {
          const root = this.rootOf(chat, true), file = inside(root, f.path), next = Buffer.from(String(f.content));
          if (fs.existsSync(file)) {
            const now = sha(fs.readFileSync(file));
            if (now === sha(next)) { saved.push({ path: f.path, hash: now }); continue; }
            // Changed on both sides: keep the PC's file and put the phone's version beside it.
            if (now !== f.base) { const e = path.extname(f.path), alt = f.path.slice(0, f.path.length - e.length) + " (from phone)" + e; fs.writeFileSync(inside(root, alt), next); kept.push(alt); saved.push({ path: f.path, hash: sha(next) }); continue; }
          }
          fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, next); saved.push({ path: f.path, hash: sha(next) });
        } catch (e) { this.log?.(e.message); }
      }
      if (added) { chat.messages.sort((a, b) => a.ts - b.ts); chat.updated = Math.max(chat.updated, ...chat.messages.map((m) => m.ts)); }
      if (added || saved.length) this.store.saveChat(chat);
      results.push({ id: c.id, added, saved, kept });
    }
    if (results.some((r) => r.added || r.saved?.length)) this.onSync?.(results.filter((r) => r.added).length);
    return results;
  }
}
module.exports = { Bridge };
