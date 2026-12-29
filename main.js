const { app, BrowserWindow, ipcMain, dialog, shell, globalShortcut, nativeTheme, session, Menu, clipboard } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const { randomUUID } = require("node:crypto");
const { Store } = require("./store");
const { walk, inside, stopAll } = require("./tools");
const { runAgent } = require("./agent");
const { Bridge } = require("./bridge");
const { setupUpdates } = require("./updates");

if (process.env.UNCHAINED_DATA) app.setPath("userData", process.env.UNCHAINED_DATA);
const BASE = process.env.UNCHAINED_OLLAMA || "http://127.0.0.1:11434";
if (!app.requestSingleInstanceLock()) app.quit();

let win, store, serve, run = null, pull = null;
const approvals = new Map(), allowed = new Set(), servers = new Map();
let bridge, updates;
const send = (d) => { if (win && !win.isDestroyed()) win.webContents.send("event", d); if (d.chatId || d.type === "chats") bridge?.broadcast(d); };

// ---------- Ollama ----------
const api = async (p, body, method) => {
  const r = await fetch(BASE + p, { method: method ?? (body ? "POST" : "GET"), headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Error ${r.status}`);
  return r.json().catch(() => ({}));
};
async function ollamaStatus() {
  try { const t = await api("/api/tags"); return { running: true, models: (t.models ?? []).map((m) => ({ name: m.name, size: m.size })) }; }
  catch { return { running: false, models: [], installed: !!ollamaExe() }; }
}
function ollamaExe() {
  return [path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama", "ollama.exe"), path.join(process.env.ProgramFiles || "", "Ollama", "ollama.exe")].find((f) => fs.existsSync(f));
}
async function startOllama() {
  if ((await ollamaStatus()).running) return true;
  const exe = ollamaExe();
  if (!exe || process.env.UNCHAINED_OLLAMA) return false;
  if (!serve || serve.exitCode !== null) serve = spawn(exe, ["serve"], { windowsHide: true, stdio: "ignore", env: { ...process.env, OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" } });
  serve.on("error", () => {});
  for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 500)); if ((await ollamaStatus()).running) return true; }
  return false;
}
const capCache = new Map();
async function capabilities(model) {
  if (!capCache.has(model)) capCache.set(model, new Set((await api("/api/show", { model })).capabilities ?? []));
  return capCache.get(model);
}
async function pullModel(name) {
  if (pull) throw new Error("Another download is running.");
  pull = new AbortController();
  try {
    const r = await fetch(BASE + "/api/pull", { method: "POST", body: JSON.stringify({ model: name }), signal: pull.signal });
    let buf = ""; const dec = new TextDecoder();
    for await (const c of r.body) {
      buf += dec.decode(c, { stream: true });
      const lines = buf.split("\n"); buf = lines.pop();
      for (const l of lines) if (l.trim()) { const j = JSON.parse(l); if (j.error) throw new Error(j.error); send({ type: "pull", name, ...j }); }
    }
    return true;
  } finally { pull = null; }
}

// ---------- Project folders and preview ----------
const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "project";
function projectsDir() { return store.settings.projectsDir || path.join(app.getPath("documents"), "Unchained Projects"); }
function rootOf(chat, create) {
  const p = store.projects.find((x) => x.id === chat.projectId);
  if (p && fs.existsSync(p.folder)) return p.folder;
  if (chat.folder && fs.existsSync(chat.folder)) return chat.folder;
  if (!create) throw new Error("This chat has no project folder yet.");
  const base = path.join(projectsDir(), slug(chat.title));
  let dir = base;
  for (let i = 2; fs.existsSync(dir); i++) dir = `${base}-${i}`;
  fs.mkdirSync(dir, { recursive: true });
  chat.folder = dir; store.saveChat(chat);
  return dir;
}
const MIME = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", ico: "image/x-icon", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4", woff2: "font/woff2", wasm: "application/wasm" };
/** Each folder gets its own local-only static server, so pages behave like a real site. */
function serverFor(root) {
  if (servers.has(root)) return servers.get(root);
  const ready = new Promise((resolve, reject) => {
    const srv = http.createServer((q, s) => {
      try {
        if (q.headers.host !== `127.0.0.1:${srv.address().port}`) { s.writeHead(403); return s.end(); }
        let f = inside(root, "." + decodeURIComponent(new URL(q.url, "http://x").pathname));
        if (fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
        const data = fs.readFileSync(f);
        const type = MIME[path.extname(f).slice(1).toLowerCase()] ?? "text/plain";
        s.writeHead(200, { "Content-Type": type + (/^text|json|svg/.test(type) ? "; charset=utf-8" : ""), "Cache-Control": "no-store" });
        s.end(data);
      } catch { s.writeHead(404); s.end("Not found"); }
    });
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${srv.address().port}/`));
  });
  servers.set(root, ready);
  return ready;
}
const pageUrl = async (root, p) => (await serverFor(root)) + path.relative(fs.realpathSync(root), inside(root, p)).split(path.sep).map(encodeURIComponent).join("/");

/** prompt() does nothing in the preview, and only fails once somebody clicks, so look for it in the code. */
function unsupportedPopups(root, file) {
  const html = fs.readFileSync(file, "utf8"), found = [];
  const files = [[path.basename(file), html]];
  for (const m of html.matchAll(/<script[^>]+src=["']([^"'?#]+)/gi)) {
    if (/^(?:[a-z]+:)?\/\//i.test(m[1])) continue;
    try { files.push([m[1], fs.readFileSync(inside(root, path.relative(root, path.resolve(path.dirname(file), m[1].replace(/^\//, "")))), "utf8")]); } catch {}
  }
  if (files.some(([, t]) => /function\s+prompt\b|\b(?:const|let|var)\s+prompt\b/.test(t))) return found; // the page has its own
  for (const [name, t] of files) t.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " ")).split("\n").forEach((line, i) => {
    if (/(?:^|[^\w$.'"`])(?:window\.)?prompt\s*\((?![^)]*\)\s*\{)/.test(line.replace(/(^|\s)\/\/.*$/, "")) && found.length < 5) found.push(`${name} line ${i + 1} uses the browser's prompt() pop-up, which does not work here. Use a text box and a button in the page instead.`);
  });
  return found;
}

/** Runs inside the page: fills in the boxes, presses the buttons, and notes which press caused which error. */
async function useControls() {
  const errors = [], pressed = new Set(), end = Date.now() + 5000, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // These come from the hidden test window (no focus, no permissions), not from the page's own code.
  const notTheirs = /NotAllowedError|AbortError|SecurityError|NotSupportedError|NotFoundError: Requested device|not focused|permission|fullscreen|pointer ?lock|play\(\)/i;
  let step = "";
  const note = (e) => { const m = String(e?.stack && e?.message ? `${e.name}: ${e.message}` : e?.message ?? e); if (step && !notTheirs.test(m) && errors.length < 5 && !errors.some((x) => x.endsWith(m))) errors.push(`After ${step}: ${m}`); };
  const onError = (e) => note(e.error ?? e.message), onReject = (e) => note(e.reason);
  addEventListener("error", onError); addEventListener("unhandledrejection", onReject);
  window.alert = () => {}; window.confirm = () => true;
  const visible = (n) => n.getClientRects().length && getComputedStyle(n).visibility !== "hidden" && !n.disabled;
  const VALUE = { number: "5", range: "5", date: "2030-01-15", time: "10:30", "datetime-local": "2030-01-15T10:30", month: "2030-01", week: "2030-W03", email: "test@example.com", url: "https://example.com", tel: "5550100", color: "#33aa77" };
  const fill = () => { for (const n of document.querySelectorAll("input,textarea")) {
    if (!visible(n) || n.readOnly || n.value || /^(checkbox|radio|file|button|submit|reset|image|hidden|password)$/.test(n.type)) continue;
    n.value = VALUE[n.type] ?? "Test item"; n.dispatchEvent(new Event("input", { bubbles: true })); n.dispatchEvent(new Event("change", { bubbles: true }));
  } };
  // Controls that appear along the way (such as a new item's Delete button) get a turn too.
  while (Date.now() < end && pressed.size < 40) {
    const n = [...document.querySelectorAll("button,input[type=button],input[type=submit],input[type=checkbox],[role=button]")].find((x) => !pressed.has(x) && visible(x) && !x.closest("a[href]"));
    if (!n) break;
    pressed.add(n);
    const name = (n.innerText || n.value || n.getAttribute("aria-label") || n.title || n.id || n.type || "a control").trim().replace(/\s+/g, " ").slice(0, 40);
    step = "filling in the boxes"; fill();
    step = `pressing "${name}"`; n.click(); await wait(70);
  }
  await wait(250);
  removeEventListener("error", onError); removeEventListener("unhandledrejection", onReject);
  return { errors, tried: pressed.size };
}

async function checkPage(root, page, script) {
  const file = inside(root, page);
  if (!fs.existsSync(file)) throw new Error("File not found.");
  const problems = unsupportedPopups(root, file);
  const w = new BrowserWindow({ show: false, width: 1100, height: 760, webPreferences: { partition: "preview-check", sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, disableDialogs: true } });
  const wc = w.webContents;
  const limit = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(what + " took too long (possible endless loop).")), ms); })]).finally(() => clearTimeout(t)); };
  try {
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-navigate", (e) => e.preventDefault());
    let using = false, tried = 0;
    wc.on("console-message", (e) => { if (using) return; if (e.level === "error" && problems.length < 15) problems.push(`${e.message} (${path.basename(e.sourceId || page)}:${e.lineNumber})`); });
    wc.on("render-process-gone", () => problems.push("The page crashed."));
    session.fromPartition("preview-check").removeAllListeners("will-download").on("will-download", (e) => e.preventDefault());
    session.fromPartition("preview-check").webRequest.onCompleted((d) => { if (d.statusCode >= 400 && !d.url.endsWith("favicon.ico")) problems.push(`Missing file: ${d.url.replace(/^http:\/\/127\.0\.0\.1:\d+\//, "")}`); });
    let info = {}, result;
    try {
      await limit(w.loadURL(await pageUrl(root, page)), 15000, "Loading the page");
      await new Promise((r) => setTimeout(r, 900));
      info = await limit(wc.executeJavaScript(`({title:document.title,text:(document.body?.innerText||"").slice(0,1500),controls:document.querySelectorAll("button,input,select,textarea,a,canvas").length,elements:document.body?.querySelectorAll("*").length||0,overflow:document.documentElement.scrollWidth>innerWidth+4})`), 8000, "Reading the page");
      if (!info.elements && !info.text) problems.push("The page is blank.");
      if (info.overflow) problems.push("The page is wider than the window and scrolls sideways.");
    } catch (e) { problems.push(e.message); }
    let scriptError;
    if (script && info.elements !== undefined) {
      try {
        // Accept both an expression and a function body with return statements.
        const code = `(async()=>{const src=${JSON.stringify(String(script))};let f;try{f=new Function("return (async()=>("+src.replace(/;\\s*$/,"")+"\\n))()")}catch{f=new Function("return (async()=>{"+src+"\\n})()")}const r=await f();try{return typeof r==="string"?r:JSON.stringify(r)}catch{return String(r)}})()`;
        result = await limit(wc.executeJavaScript(code, true), 15000, "The test script");
        await new Promise((r) => setTimeout(r, 200));
      } catch (e) { scriptError = e.message; }
    }
    if (info.elements && !problems.length) {
      using = true; // the page's own error report below also says which button it was
      try { const u = await limit(wc.executeJavaScript(`(${useControls})()`, true), 9000, "Using the page's controls"); tried = u.tried; problems.push(...u.errors); }
      catch (e) { if (/endless loop/.test(e.message)) problems.push(e.message); } // a page that reloads itself ends the try-out early
    }
    const unique = [...new Set(problems)];
    const report = [unique.length ? "PROBLEMS:\n- " + unique.join("\n- ") : "No errors.", `Title: ${info.title || "(none)"}. Controls: ${info.controls ?? 0}.`, tried && `${tried} controls were pressed automatically.`, info.text && "Visible text:\n" + info.text, script && (scriptError ? "Your test script failed: " + scriptError : "Test script returned: " + (result ?? "undefined (return a value to see it)"))].filter(Boolean).join("\n");
    return { problems: unique, tried, report: report.slice(0, 5000) };
  } finally { w.destroy(); }
}

// ---------- Running a turn ----------
const chatOf = (id) => { const c = store.chats.get(id); if (!c) throw new Error("That chat no longer exists."); return c; };
async function start(chat) {
  if (run) throw new Error("The model is still working on another reply.");
  const ac = new AbortController();
  run = { chatId: chat.id, ac };
  const emit = (type, data) => send({ type, chatId: chat.id, data });
  emit("run_start");
  let error = null;
  try {
    if (!(await startOllama())) throw new Error("Ollama is not running. Open Settings → Model.");
    let caps;
    try { caps = await capabilities(store.settings.model); } catch { throw new Error(`The model "${store.settings.model}" is not downloaded. Open Settings → Model.`); }
    if (chat.mode === "build" && !caps.has("tools")) emit("notice", "This model has no tool support, so building will be limited.");
    await runAgent(chat, {
      base: BASE, store, emit, caps, signal: ac.signal,
      root: (create) => rootOf(chat, create),
      checkPage: (p, s) => checkPage(rootOf(chat, false), p, s),
      approve: (command) => {
        if (store.settings.autoRun || allowed.has(chat.id)) return true;
        const id = randomUUID();
        return new Promise((resolve) => {
          const done = (v) => { approvals.delete(id); resolve(v); };
          approvals.set(id, { done, chatId: chat.id, command });
          ac.signal.addEventListener("abort", () => done(false), { once: true });
          emit("approval", { id, command });
        });
      },
    });
  } catch (e) {
    if (!ac.signal.aborted) {
      error = /fetch failed|ECONN|terminated/i.test(e.message) ? "Lost the connection to the model. Your PC may be low on memory." : e.message;
      chat.messages.push({ id: randomUUID(), ts: Date.now(), role: "assistant", content: "", error });
      store.saveChat(chat);
    }
  } finally {
    run = null;
    emit("run_end", { error, stopped: ac.signal.aborted });
    if (win && !win.isDestroyed() && !win.isFocused()) win.flashFrame(true);
  }
}
const begin = (chat) => { start(chat).catch((e) => send({ type: "toast", data: e.message })); };
const idle = () => { if (run) throw new Error("Stop the current reply first."); };

function readAttachment(file) {
  const st = fs.statSync(file), name = path.basename(file), ext = path.extname(name).slice(1).toLowerCase();
  if (!st.isFile()) throw new Error(`${name} is not a file.`);
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext)) {
    if (st.size > 10e6) throw new Error(`${name} is larger than 10 MB.`);
    return { kind: "image", name, data: fs.readFileSync(file).toString("base64") };
  }
  if (st.size > 1e6) throw new Error(`${name} is larger than 1 MB.`);
  const buf = fs.readFileSync(file);
  if (buf.includes(0)) throw new Error(`${name} is not a text file or image.`);
  return { kind: "text", name, data: buf.toString("utf8") };
}

const handlers = {
  init: async () => ({ settings: store.settings, projects: store.projects, memory: store.memory, chats: store.list(), projectsDir: projectsDir(), running: run?.chatId ?? null, version: app.getVersion() }),
  status: async () => { await startOllama(); return ollamaStatus(); },
  listChats: (q) => store.list(q),
  getChat: (id) => {
    const c = chatOf(id);
    let folder = null; try { folder = rootOf(c, false); } catch {}
    return { ...c, root: folder, running: run?.chatId === id, approvals: [...approvals].filter(([, a]) => a.chatId === id).map(([aid, a]) => ({ id: aid, command: a.command })) };
  },
  newChat: (props) => { const p = props ?? {}; return store.newChat({ mode: ["chat", "plan", "build"].includes(p.mode) ? p.mode : "build", projectId: p.projectId ?? null }).id; },
  updateChat: (id, patch) => { const c = chatOf(id); for (const k of ["title", "pinned", "mode", "projectId"]) if (k in patch) c[k] = patch[k]; store.saveChat(c); },
  deleteChat: (id) => { if (run?.chatId === id) run.ac.abort(); store.deleteChat(id); },
  send: (id, text, attachments = []) => {
    idle(); const c = chatOf(id);
    let content = String(text).trim(); const images = [], names = [];
    for (const a of attachments) {
      names.push(a.name);
      if (a.kind === "image") images.push(a.data);
      else content += `\n\nAttached file "${a.name}":\n\`\`\`\n${a.data.slice(0, 30000)}\n\`\`\``;
    }
    if (!content && !images.length) throw new Error("Write a message first.");
    if (!c.messages.length) c.title = (String(text).trim().split(/\s+/).slice(0, 7).join(" ") || names[0] || "New chat").slice(0, 60);
    c.messages.push({ id: randomUUID(), ts: Date.now(), role: "user", content, shown: String(text).trim(), names, ...(images.length && { images }) });
    c.updated = Date.now(); store.saveChat(c); begin(c);
  },
  stop: () => { run?.ac.abort(); },
  regenerate: (id) => {
    idle(); const c = chatOf(id);
    const i = c.messages.findLastIndex((m) => m.role === "user" && !m.auto);
    if (i < 0) throw new Error("There is nothing to retry.");
    c.messages.length = i + 1; store.saveChat(c); begin(c);
  },
  editMessage: (id, msgId, text) => {
    idle(); const c = chatOf(id), i = c.messages.findIndex((m) => m.id === msgId && m.role === "user");
    if (i < 0) throw new Error("Message not found.");
    if (!String(text).trim()) throw new Error("Write a message first.");
    const m = c.messages[i], tail = m.content.slice((m.shown ?? m.content).length);
    c.messages.length = i + 1; m.shown = String(text).trim(); m.content = m.shown + tail;
    store.saveChat(c); begin(c);
  },
  approve: (aid, answer) => { const a = approvals.get(aid); if (!a) return; if (answer === "always") allowed.add(a.chatId); a.done(answer !== "deny"); },
  undo: (id, msgId) => {
    idle(); const c = chatOf(id), m = c.messages.find((x) => x.id === msgId);
    const cp = m?.checkpoint && store.read(path.join("checkpoints", m.checkpoint + ".json"), null);
    if (!cp) throw new Error("There is nothing to undo.");
    const root = rootOf(c, false), redo = {};
    for (const [file, data] of Object.entries(cp)) {
      const f = inside(root, path.relative(fs.realpathSync(root), file));
      redo[f] = fs.existsSync(f) ? fs.readFileSync(f).toString("base64") : null;
      if (data === null) fs.rmSync(f, { force: true }); else { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(data, "base64")); }
    }
    store.write(path.join("checkpoints", m.checkpoint + ".json"), redo);
    m.undone = !m.undone; store.saveChat(c);
    return m.undone;
  },
  files: (id) => { try { return walk(rootOf(chatOf(id), false)).sort((a, b) => a.path.localeCompare(b.path)); } catch { return []; } },
  readFile: (id, p) => { const b = fs.readFileSync(inside(rootOf(chatOf(id), false), p)); if (b.includes(0)) return "(This is not a text file.)"; return b.toString("utf8").slice(0, 400000); },
  preview: (id, p) => pageUrl(rootOf(chatOf(id), false), p),
  openInBrowser: async (id, p) => shell.openExternal(await pageUrl(rootOf(chatOf(id), false), p)),
  openFolder: (id) => shell.openPath(rootOf(chatOf(id), false)),
  chooseFolder: async (id) => {
    const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
    if (r.canceled) return null;
    if (id) { const c = chatOf(id); c.folder = r.filePaths[0]; c.projectId = null; store.saveChat(c); }
    return r.filePaths[0];
  },
  attach: async () => { const r = await dialog.showOpenDialog(win, { properties: ["openFile", "multiSelections"] }); return r.canceled ? [] : r.filePaths.map(readAttachment); },
  attachPaths: (paths) => paths.map(readAttachment),
  saveSettings: (patch) => { const s = store.setSettings(patch); nativeTheme.themeSource = s.theme; return s; },
  phone: () => bridge.info(),
  setPhone: async (on) => { if (on) await bridge.start(!!process.env.UNCHAINED_LOCAL_PHONE); else await bridge.stop(); store.setSettings({ phone: !!on }); return bridge.info(); },
  resetPhone: () => { bridge.reset(); return bridge.info(); },
  updateState: () => updates.state(),
  checkUpdate: () => updates.check(),
  installUpdate: () => { idle(); updates.install(); },
  saveMemory: (list) => { store.setMemory(list); return store.memory; },
  saveProject: (p) => {
    if (!p.name?.trim() || !p.folder) throw new Error("A project needs a name and a folder.");
    const q = { id: p.id || randomUUID(), name: p.name.trim(), folder: p.folder, instructions: p.instructions || "" };
    store.setProjects(store.projects.some((x) => x.id === q.id) ? store.projects.map((x) => (x.id === q.id ? q : x)) : [...store.projects, q]);
    return store.projects;
  },
  deleteProject: (id) => { store.setProjects(store.projects.filter((p) => p.id !== id)); for (const c of store.chats.values()) if (c.projectId === id) { c.projectId = null; store.saveChat(c); } return store.projects; },
  pull: (name) => { const n = String(name).trim(); if (!n) throw new Error("Enter a model name."); return pullModel(n); },
  cancelPull: () => { pull?.abort(); },
  deleteModel: (name) => { capCache.delete(name); return api("/api/delete", { model: name }, "DELETE"); },
  exportChat: async (id, file) => {
    const c = chatOf(id);
    if (!file || !process.env.UNCHAINED_DATA) { const r = await dialog.showSaveDialog(win, { defaultPath: slug(c.title) + ".md" }); if (r.canceled) return false; file = r.filePath; }
    const body = c.messages.filter((m) => m.role !== "tool" && !m.auto && (m.content || m.tool_calls)).map((m) => (m.role === "user" ? `## You\n\n${m.content}` : `## Assistant\n\n${m.content || ""}${(m.tool_calls ?? []).map((t) => `\n- Used \`${t.function.name}\` ${t.function.arguments?.path ?? ""}`).join("")}`)).join("\n\n");
    fs.writeFileSync(file, `# ${c.title}\n\n${body}\n`); return true;
  },
  copy: (t) => clipboard.writeText(String(t)),
  openLink: (u) => { if (/^https?:\/\//i.test(u)) return shell.openExternal(u); },
  getOllama: () => shell.openExternal("https://ollama.com/download"),
};

app.whenReady().then(() => {
  store = new Store(app.getPath("userData"));
  nativeTheme.themeSource = store.settings.theme;
  bridge = new Bridge({ store, handlers, rootOf, version: app.getVersion(), appDir: path.join(__dirname, "phone"), log: console.warn });
  bridge.onSync = (n) => send({ type: "chats", data: n });
  if (store.settings.phone) bridge.start(!!process.env.UNCHAINED_LOCAL_PHONE).catch((e) => { bridge.lastError = e.message; });
  updates = setupUpdates({ enabled: () => store.settings.autoUpdate, busy: () => !!run, send });
  Menu.setApplicationMenu(null);
  for (const s of [session.defaultSession, session.fromPartition("preview-check")]) { s.setPermissionRequestHandler((_w, _p, cb) => cb(false)); s.setPermissionCheckHandler(() => false); }
  const appUrl = pathToFileURL(path.join(__dirname, "renderer", "index.html")).href;
  ipcMain.handle("api", async (e, name, args) => {
    // Only the app's own page may call in; previewed pages run in a frame and may not.
    if (!e.senderFrame || e.senderFrame !== win.webContents.mainFrame || e.senderFrame.url.split("#")[0] !== appUrl) throw new Error("Not allowed.");
    if (!Object.hasOwn(handlers, name)) throw new Error("Unknown action.");
    try { return { ok: await handlers[name](...args) }; } catch (err) { return { error: err.message }; }
  });
  win = new BrowserWindow({ width: 1360, height: 860, minWidth: 720, minHeight: 520, show: false, title: "Unchained", backgroundColor: nativeTheme.shouldUseDarkColors ? "#091012" : "#e9f0ed", webPreferences: { preload: path.join(__dirname, "preload.js"), sandbox: true, contextIsolation: true, spellcheck: true } });
  win.once("ready-to-show", () => win.show());
  win.on("focus", () => win.flashFrame(false));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("before-input-event", (e, i) => { if (i.type === "keyDown" && i.key === "F12") win.webContents.toggleDevTools(); });
  win.loadURL(appUrl);
  globalShortcut.register("Control+Alt+U", () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); send({ type: "focus" }); });
});
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => { run?.ac.abort(); stopAll(); bridge?.stop(); globalShortcut.unregisterAll(); if (serve && serve.exitCode === null) serve.kill(); });
