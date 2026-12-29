// Proves a reply survives more than five silent minutes.
import { createRequire } from "node:module"; import { server } from "./mock.mjs"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const require = createRequire(import.meta.url), { runAgent } = require("../agent.js"), { Store } = require("../store.js");
await new Promise((r) => server.listen(0, "127.0.0.1", r)); const store = new Store(mkdtempSync(join(tmpdir(), "sil-"))), c = store.newChat({ mode: "chat" }); c.messages.push({ role: "user", content: "silent please" });
const t = Date.now(); await runAgent(c, { base: `http://127.0.0.1:${server.address().port}`, store, emit() {}, caps: new Set(["thinking"]), signal: new AbortController().signal, root() {}, approve() {}, checkPage() {} });
console.log(`${((Date.now() - t) / 1000).toFixed(0)}s silent ->`, c.messages.at(-1).content); process.exit(0);
