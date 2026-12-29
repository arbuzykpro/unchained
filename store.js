// Plain JSON storage in the app's own data folder.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DEFAULTS = {
  model: "huihui_ai/qwen3.5-abliterated:9b-OmniCoder",
  numCtx: 16384, boost: true, temperature: 0.6, thinking: true, theme: "system",
  instructions: "", autoRun: false, phone: false, autoUpdate: true, autoFix: true, web: true, useMemory: true,
  projectsDir: "",
  prompts: [
    { name: "fix", text: "Find and fix the bugs in this project. Check the result afterwards." },
    { name: "improve", text: "Improve the design and usability of what you built. Keep every feature working." },
    { name: "explain", text: "Explain how this works in plain language." },
    { name: "test", text: "Test every feature of this project, then fix anything that fails." },
  ],
};

class Store {
  constructor(dir) {
    this.dir = dir;
    for (const d of ["chats", "checkpoints"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
    this.settings = { ...DEFAULTS, ...this.read("settings.json", {}) };
    this.memory = this.read("memory.json", []);
    this.projects = this.read("projects.json", []);
    this.deleted = this.read("deleted.json", []);
    this.chats = new Map();
    for (const f of fs.readdirSync(path.join(dir, "chats"))) {
      if (!f.endsWith(".json")) continue;
      const c = this.read(path.join("chats", f), null);
      if (c?.id) this.chats.set(c.id, c);
    }
  }
  read(name, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, name), "utf8")); } catch { return fallback; }
  }
  write(name, value) {
    const file = path.join(this.dir, name);
    fs.writeFileSync(file + ".tmp", JSON.stringify(value));
    fs.renameSync(file + ".tmp", file);
  }
  setSettings(patch) {
    for (const k of Object.keys(patch)) if (k in DEFAULTS) this.settings[k] = patch[k];
    this.write("settings.json", this.settings);
    return this.settings;
  }
  setMemory(list) { this.memory = list.map(String).filter((s) => s.trim()).slice(0, 100); this.write("memory.json", this.memory); }
  setProjects(list) { this.projects = list; this.write("projects.json", list); }
  newChat(props = {}) {
    const c = { id: randomUUID(), title: "New chat", created: Date.now(), updated: Date.now(), pinned: false, mode: "build", projectId: null, folder: null, messages: [], ...props };
    this.chats.set(c.id, c);
    return c;
  }
  saveChat(c) { if (this.chats.has(c.id)) this.write(path.join("chats", c.id + ".json"), c); }
  deleteChat(id) {
    const c = this.chats.get(id);
    if (!c) return;
    this.chats.delete(id);
    this.deleted = [...this.deleted, id].slice(-2000); this.write("deleted.json", this.deleted);
    for (const m of c.messages) if (m.checkpoint) fs.rmSync(path.join(this.dir, "checkpoints", m.checkpoint + ".json"), { force: true });
    fs.rmSync(path.join(this.dir, "chats", id + ".json"), { force: true });
  }
  list(query = "") {
    const q = query.trim().toLowerCase();
    return [...this.chats.values()]
      .filter((c) => c.messages.length && (!q || c.title.toLowerCase().includes(q) || c.messages.some((m) => !m.auto && m.role !== "tool" && (m.content || "").toLowerCase().includes(q))))
      .sort((a, b) => b.pinned - a.pinned || b.updated - a.updated)
      .map(({ id, title, updated, pinned, projectId }) => ({ id, title, updated, pinned, projectId }));
  }
}
module.exports = { Store, DEFAULTS };
