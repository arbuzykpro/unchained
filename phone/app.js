"use strict";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128; const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join(""); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let toastTimer;
function toast(t) { const d = document.querySelector("dialog[open]"); (d || document.body).append($("toast")); $("toast").textContent = t; $("toast").hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $("toast").hidden = true; }, 4500); }
const tap = (n, f) => n.addEventListener("click", async (e) => { try { await f(e); } catch (err) { toast(err.message); } });

// ---------- iPhone features (absent in a browser) ----------
const nat = window.webkit?.messageHandlers?.native;
const native = async (op, data = {}) => (nat ? nat.postMessage({ op, ...data }) : null);
const secret = {
  async get(k) { return nat ? (await native("getSecret", { key: k })) || "" : localStorage.getItem("s." + k) || ""; },
  async set(k, v) { if (nat) await native("setSecret", { key: k, value: v }); else if (v) localStorage.setItem("s." + k, v); else localStorage.removeItem("s." + k); },
};

// ---------- Storage on the phone ----------
const db = new Promise((ok, no) => { const r = indexedDB.open("unchained", 1); r.onupgradeneeded = () => r.result.createObjectStore("chats", { keyPath: "id" }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = async (mode, f) => { const s = (await db).transaction("chats", mode).objectStore("chats"), r = f(s); return new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); };
const local = { all: () => tx("readonly", (s) => s.getAll()), get: (id) => tx("readonly", (s) => s.get(id)), put: (c) => tx("readwrite", (s) => s.put(c)), del: (id) => tx("readwrite", (s) => s.delete(id)) };
const prefs = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };

// ---------- Connection to the PC ----------
let pc = null, online = false, events = null, chat = null, mode = prefs.get("mode", "build"), photo = null, busyPc = null, cloudRun = null, status = "", syncing = false, live = null;
async function req(path, body, ms = 15000) {
  const r = await fetch(pc.u + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + pc.t, ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  const j = await r.json(); if (j.error) { const e = new Error(j.error); e.status = r.status; throw e; } return j;
}
const call = async (name, ...args) => (await req("/api/call/" + name, { args }, 30000)).ok;
function decode(code) {
  const j = JSON.parse(atob(code.trim().replace(/^.*[#=]/, "").replace(/-/g, "+").replace(/_/g, "/")));
  const u = new URL(j.u);
  // Codes may only point at a Tailscale address (or this same page), never at an arbitrary server.
  const m = u.hostname.match(/^100\.(\d+)\.\d+\.\d+$/), ts = m && +m[1] >= 64 && +m[1] <= 127;
  if (u.protocol !== "http:" || !(ts || u.origin === location.origin) || typeof j.t !== "string") throw new Error();
  return { u: u.origin, t: j.t };
}
async function pair(code) {
  let next; try { next = decode(code); } catch { throw new Error("That code is not valid. Copy it again from Settings → Phone on your PC."); }
  const old = pc; pc = next;
  try { await req("/api/hello", null, 8000); } catch (e) { pc = old; throw new Error(e.status === 401 ? e.message : "Can't reach your PC. Check that Unchained is open there and Tailscale is on for both."); }
  await secret.set("pc", JSON.stringify(next)); toast("Connected to your PC."); await check();
}
let checking = false;
async function check() {
  if (checking || document.hidden) return; checking = true;
  try {
    let up = false;
    if (pc) try { await req("/api/hello", null, 5000); up = true; } catch (e) { if (e.status === 401 && online) toast(e.message); }
    const was = online; online = up; showLink();
    if (up && (!was || await hasDirty())) await sync();
    if (up && !was) { listen(); updateSelf().catch(() => {}); if (chat && cloudRun?.id !== chat.id) await openChat(chat.id, true); }
    if (!up && was) { events?.abort(); events = null; busyPc = null; await renderList(); render(); }
  } finally { checking = false; }
}
function showLink() { const s = online ? "pc" : "cloud"; $("link").dataset.s = pc || cloudKey ? s : ""; $("link").textContent = online ? "Your PC" : cloudKey ? "Cloud" : "Not connected"; $("tagline").textContent = online ? "Running on your PC, wherever you are." : cloudKey ? (pc ? "Your PC is off. Using the cloud until it's back." : "Using the cloud.") : "Connect your PC or add a free cloud key to start."; if (!busy()) ring.set(online || cloudKey ? "idle" : "off"); }
async function listen() {
  events?.abort(); const ac = events = new AbortController();
  try {
    const r = await fetch(pc.u + "/api/events", { headers: { Authorization: "Bearer " + pc.t }, signal: ac.signal }), rd = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf("\n\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2); if (l.startsWith("data: ")) onEvent(JSON.parse(l.slice(6))); } }
  } catch {}
  if (events === ac) { events = null; online = false; busyPc = null; await sleep(800); check(); }
}
const hasDirty = async () => prefs.get("deletes", []).length > 0 || (await local.all()).some((c) => c.dirty && cloudRun?.id !== c.id);

// ---------- Sync ----------
const wire = (c) => ({ id: c.id, title: c.title, mode: c.mode, created: c.created, messages: c.messages.filter((m) => m.role !== "tool" && !m.error && !m.tool_calls).map(({ id, ts, role, content, shown, images }) => ({ id, ts, role, content, shown, images })), files: (c.files ?? []).filter((f) => f.changed).map(({ path, content, base }) => ({ path, content, base })) });
async function sync() {
  if (syncing || !online) return; syncing = true;
  try {
    for (const id of prefs.get("deletes", [])) { await call("deleteChat", id); prefs.set("deletes", prefs.get("deletes", []).filter((x) => x !== id)); }
    const dirty = (await local.all()).filter((c) => c.dirty && cloudRun?.id !== c.id); let n = 0;
    for (const c of dirty) {
      const sent = wire(c), [r] = (await req("/api/sync", { chats: [sent] }, 60000)).ok;
      if (!r) continue;
      if (r.deleted) { await local.del(c.id); if (chat?.id === c.id) go("home"); continue; }
      const cur = await local.get(c.id); if (!cur) continue;
      for (const s of r.saved ?? []) { const f = cur.files?.find((x) => x.path === s.path), was = sent.files.find((x) => x.path === s.path); if (f && f.content === was?.content) { f.base = s.hash; f.changed = false; } }
      cur.dirty = cur.messages.length !== c.messages.length || !!cur.files?.some((f) => f.changed); await local.put(cur); n++;
      if (r.kept?.length) toast(`Your PC had changed ${r.kept.length > 1 ? "some files" : "a file"} too, so both versions were kept.`);
    }
    const list = await call("listChats", ""), ids = new Set(list.map((c) => c.id));
    for (const c of await local.all()) if (!c.dirty && !ids.has(c.id) && cloudRun?.id !== c.id) await local.del(c.id);
    for (const s of list) { const c = await local.get(s.id); if (!c) await local.put({ ...s, mode: "build", messages: [], stub: true }); else if (c.title !== s.title || c.pinned !== s.pinned || c.updated !== s.updated) await local.put({ ...c, title: s.title, pinned: s.pinned, updated: s.updated, stale: c.stale || c.updated !== s.updated }); }
    if (n) toast(n === 1 ? "Your PC now has the chat you had in the cloud." : `Your PC now has ${n} chats from the cloud.`);
    await renderList(); cacheRecent();
  } finally { syncing = false; }
}
/** Keep recent chats and their files on the phone, so the cloud can continue them when the PC is off. */
async function pullChat(id) {
  const c = await call("getChat", id), old = await local.get(id); let files = old?.files ?? [];
  if (!old?.dirty) files = (await req("/api/snapshot", { id })).ok;
  const rec = { id, title: c.title, mode: c.mode, pinned: c.pinned, created: c.created, updated: c.updated, messages: c.messages, approvals: c.approvals, files, dirty: !!old?.dirty };
  if (c.running) busyPc = id; else if (busyPc === id) busyPc = null;
  await local.put(rec); return rec;
}
async function cacheRecent() { const l = (await local.all()).filter((c) => (c.stub || c.stale) && !c.dirty).sort((a, b) => b.updated - a.updated).slice(0, 15); for (const c of l) { if (!online) return; try { await pullChat(c.id); } catch { return; } } }

// ---------- Free cloud ----------
const CLOUD = "https://openrouter.ai/api/v1", PREFERRED = ["z-ai/glm-5.3:free", "nvidia/nemotron-3-ultra-550b-a55b:free", "openrouter/free"];
let cloudKey = "", freeModels = [];
async function loadFree() {
  if (freeModels.length) return freeModels;
  const r = await fetch(CLOUD + "/models", { signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error("The cloud service is not answering.");
  freeModels = (await r.json()).data.filter((m) => Object.values(m.pricing).every((p) => typeof p !== "string" || !(+p > 0)) && (m.id.endsWith(":free") || m.id === "openrouter/free")).map((m) => ({ id: m.id, name: m.name, vision: !!m.architecture?.input_modalities?.includes("image") }));
  return freeModels;
}
async function cloudModel(needsVision) {
  const free = await loadFree(), want = prefs.get("cloudModel", ""), ok = (id) => free.find((m) => m.id === id && (!needsVision || m.vision));
  const m = ok(want) ?? PREFERRED.map(ok).find(Boolean) ?? free.find((x) => !needsVision || x.vision); if (!m) throw new Error("No free cloud model is available right now."); return m.id;
}
const CLOUD_PROMPT = {
  chat: "You are a helpful, direct assistant. Answer clearly and concisely in Markdown.",
  plan: "You are a careful software planner. Write a short plan: what will be built, the files, the features and how each will be tested. Do not write the code yet.",
  build: "You build small apps and pages that run on a phone and a PC. When asked to make or change something, output every new or changed file in full: a line with only the file name in bold, such as **index.html**, then one fenced code block with the complete content. Prefer one self-contained index.html with inline CSS and JavaScript, touch friendly, polished, complete, with no internet files and no placeholders. Put nothing else in code blocks. End with one or two short sentences on what you made. If the user only asks a question, just answer it.",
};
function takeFiles(text) {
  const files = [], def = { html: "index.html", css: "style.css", js: "script.js", javascript: "script.js", py: "main.py", python: "main.py" };
  const rest = text.replace(/(?:^|\n)([^\n]*)\n+```([\w+-]*)[^\n]*\n([\s\S]*?)\n```/g, (all, head, lang, code) => { const n = head.match(/([\w-]+(?:\/[\w-]+)*\.(?:html?|css|js|json|py|ts|md|txt|svg|ps1))\b/i)?.[1] ?? (code.split("\n").length >= 12 ? def[lang.toLowerCase()] : null); if (!n || files.some((f) => f.path === n)) return all; files.push({ path: n, content: code + "\n" }); return "\n"; });
  return { files, rest: rest.trim() };
}
async function cloudReply(c, note) {
  const ac = new AbortController(); cloudRun = { id: c.id, ac, text: "" }; status = "Thinking in the cloud"; render(); showSend(); ring.set("think");
  try {
    const history = c.messages.filter((m) => (m.role === "user" || m.role === "assistant") && !m.error && (m.content || m.images)).slice(-16), pics = history.some((m) => m.images?.length);
    const model = await cloudModel(pics), files = (c.files ?? []).filter((f) => f.content.length < 60000).slice(0, 12);
    const system = CLOUD_PROMPT[c.mode] + (files.length && c.mode !== "chat" ? "\n\nCurrent project files:\n" + files.map((f) => `**${f.path}**\n\`\`\`\n${f.content}\n\`\`\``).join("\n\n") : "");
    const messages = [{ role: "system", content: system }, ...history.map((m) => ({ role: m.role, content: m.images?.length ? [{ type: "text", text: m.content || "Look at this." }, ...m.images.map((d) => ({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + d } }))] : m.content })), ...(note ? [{ role: "user", content: note }] : [])];
    // max_price 0 makes the service itself refuse anything that would cost money.
    const r = await fetch(CLOUD + "/chat/completions", { method: "POST", signal: ac.signal, headers: { Authorization: "Bearer " + cloudKey, "Content-Type": "application/json" }, body: JSON.stringify({ model, messages, stream: true, provider: { max_price: { prompt: 0, completion: 0, request: 0, image: 0 } } }) });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(r.status === 401 ? "The cloud key was not accepted. Check it in Settings." : r.status === 429 ? "The free cloud limit is used up for now. Try again later, or pick another free model in Settings." : e.error?.message || `The cloud service answered ${r.status}.`); }
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith("data: ") || l === "data: [DONE]") continue;
        const j = JSON.parse(l.slice(6)); if (j.error) throw new Error(j.error.message || "The cloud model stopped."); const d = j.choices?.[0]?.delta?.content;
        if (d) { cloudRun.text += d; status = "Writing"; ring.set("write"); drawLive(cloudRun.text); }
      }
    }
    if (!cloudRun.text.trim()) throw new Error("The cloud model sent an empty reply. Try again.");
    const { files: made, rest } = c.mode === "build" ? takeFiles(cloudRun.text) : { files: [], rest: cloudRun.text };
    c.files ??= []; for (const f of made) { const o = c.files.find((x) => x.path === f.path); if (o) Object.assign(o, { content: f.content, changed: true }); else c.files.push({ ...f, changed: true }); }
    c.messages.push({ id: uuid(), ts: Date.now(), role: "assistant", content: rest || "Done.", cloud: true, made: made.map((f) => f.path) });
    return made;
  } catch (e) {
    if (ac.signal.aborted) { if (cloudRun.text) c.messages.push({ id: uuid(), ts: Date.now(), role: "assistant", content: cloudRun.text, cloud: true, stopped: true }); }
    else c.messages.push({ id: uuid(), ts: Date.now(), role: "assistant", content: "", error: /Failed to fetch|Load failed|network/i.test(e.message) ? "The connection dropped. Try again." : e.message });
    return [];
  } finally { c.updated = Date.now(); c.dirty = true; await local.put(c); }
}
async function cloudTurn(c) {
  try {
    let made = await cloudReply(c);
    for (let k = 0; made.some((f) => /\.(html?|js|css)$/i.test(f.path)) && k < 2; k++) {
      status = "Opening and testing it"; if (chat?.id === c.id) { chat = c; render(); }
      const page = pageOf(c); if (!page) break; const errs = await tryPage(c, page); const last = c.messages.at(-1);
      if (!errs.length) { last.checked = page; break; }
      if (k === 1) { last.problems = errs; break; }
      made = await cloudReply(c, `The page ${page} was opened and reported these errors:\n${errs.join("\n")}\nOutput the corrected files in full.`);
    }
  } finally { cloudRun = null; c.updated = Date.now(); await local.put(c); if (chat?.id === c.id) { chat = c; render(); } showSend(); showLink(); await renderList(); check(); }
}

// ---------- Previews ----------
const pageOf = (c) => { const p = (c.files ?? []).filter((f) => /\.html?$/i.test(f.path)); return (p.find((f) => f.path === "index.html") ?? p[0])?.path; };
function bundlePage(c, path) {
  const get = (u) => (/^(https?:|data:|\/\/)/.test(u) ? null : c.files.find((f) => f.path === u.replace(/^\.?\//, "").replace(/[?#].*$/, ""))?.content);
  let h = get(path) ?? "";
  h = h.replace(/<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi, (a, u) => { const t = /stylesheet/i.test(a) && get(u); return t ? `<style>${t}</style>` : a; }).replace(/<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (a, x, u, y) => { const t = get(u); return t ? `<script${x}${y}>${t.replace(/<\/script/gi, "<\\/script")}</script>` : a; });
  // Isolated previews have no storage of their own, so give them a temporary one, and report errors back.
  const shim = `<script>(()=>{for(const k of["localStorage","sessionStorage"]){const m=new Map();const s={getItem:x=>m.has(String(x))?m.get(String(x)):null,setItem:(x,v)=>{m.set(String(x),String(v))},removeItem:x=>{m.delete(String(x))},clear:()=>m.clear(),key:i=>[...m.keys()][i]??null,get length(){return m.size}};try{Object.defineProperty(window,k,{value:s,configurable:true})}catch{}}const p=t=>parent.postMessage({frame:"error",text:String(t).slice(0,300)},"*");addEventListener("error",e=>p(e.message?e.message+" (line "+e.lineno+")":"A file failed to load"),true);addEventListener("unhandledrejection",e=>p(e.reason?.message||e.reason));addEventListener("load",()=>setTimeout(()=>{if(!document.body||(!document.body.innerText.trim()&&!document.querySelector("canvas,svg,img,button,input")))p("The page is blank")},400))})()<\/script>`;
  return /<head[^>]*>/i.test(h) ? h.replace(/<head[^>]*>/i, (m) => m + shim) : shim + h;
}
const loaders = new Map();
addEventListener("message", (e) => { const f = [...loaders].find(([n]) => n.contentWindow === e.source); if (!f) return; if (e.data?.frame === "ready" && f[1].html) { e.source.postMessage({ html: f[1].html }, "*"); f[1].html = null; } if (e.data?.frame === "error") f[1].errors.push(e.data.text); });
function loadInto(frame, html) { const s = { html, errors: [] }; loaders.set(frame, s); frame.src = "frame.html?" + Date.now(); return s; }
async function tryPage(c, path) { const f = el("iframe", { title: "Page test" }); f.setAttribute("sandbox", "allow-scripts"); f.style.cssText = "position:fixed;left:-2000px;width:390px;height:700px"; document.body.append(f); const s = loadInto(f, bundlePage(c, path)); await sleep(2200); loaders.delete(f); f.remove(); return [...new Set(s.errors)].slice(0, 8); }
async function openResult() {
  const c = chat, fs = online && !c.dirty ? await call("files", c.id) : c.files ?? []; if (!fs.length) return;
  const first = $("pages").value; $("pages").replaceChildren(...fs.map((f) => el("option", { value: f.path, textContent: f.path }))); $("pages").value = fs.some((f) => f.path === first) ? first : (fs.find((f) => f.path === "index.html") ?? fs.find((f) => /\.html?$/i.test(f.path)) ?? fs[0]).path;
  $("show").hidden = false; await showResult(false);
}
async function showResult(code) {
  const p = $("pages").value, html = /\.html?$/i.test(p), remote = online && !chat.dirty; code ||= !html;
  $("frame").hidden = code; $("source").hidden = !code; $("code").hidden = !html; $("code").textContent = code ? "Run" : "Code";
  if (code) { $("source").textContent = remote ? await call("readFile", chat.id, p) : chat.files.find((f) => f.path === p)?.content ?? ""; return; }
  if (remote) { const r = (await req("/api/preview", { id: chat.id, path: p })).ok; $("frame").setAttribute("sandbox", "allow-scripts allow-forms allow-modals allow-same-origin"); $("frame").src = `http://${new URL(pc.u).hostname}:${r.port}${r.path}`; }
  else { $("frame").setAttribute("sandbox", "allow-scripts allow-forms allow-modals"); loadInto($("frame"), bundlePage(chat, p)); }
}

// ---------- Screens ----------
const ring = makeRing($("ring")); let liveRing = null;
const busy = () => cloudRun?.id === chat?.id && !!cloudRun || !!busyPc && busyPc === chat?.id;
function go(s) { $("home").hidden = s !== "home"; $("talk").hidden = s !== "talk"; $("show").hidden = true; if (s === "home") { chat = null; renderList(); } }
const ago = (t) => { const m = (Date.now() - t) / 60000; return m < 1 ? "now" : m < 60 ? `${m | 0} min` : m < 1440 ? `${m / 60 | 0} h` : m < 10080 ? `${m / 1440 | 0} d` : new Date(t).toLocaleDateString(); };
async function renderList() {
  const q = $("search").value.trim().toLowerCase(), all = (await local.all()).filter((c) => (c.messages.length || c.stub) && (!q || c.title.toLowerCase().includes(q) || c.messages.some((m) => m.role !== "tool" && !m.auto && (m.content || "").toLowerCase().includes(q)))).sort((a, b) => !!b.pinned - !!a.pinned || b.updated - a.updated);
  $("chats").replaceChildren(...all.map((c) => { const b = el("button", { className: "chat" }, el("b", { textContent: (c.pinned ? "★ " : "") + c.title }), el("span", { className: c.dirty ? "new" : "", textContent: c.dirty ? "waiting for PC" : ago(c.updated) })); tap(b, () => openChat(c.id)); return b; }));
  if (!all.length) $("chats").append(el("p", { className: "none", textContent: q ? "No chats match." : "Your chats will show up here." }));
}
async function openChat(id, quiet) {
  let c = await local.get(id);
  if (online && !c?.dirty && cloudRun?.id !== id) try { c = await pullChat(id); } catch (e) { if (!c || c.stub) throw e; }
  if (!c) return; if (c.stub) toast("This chat hasn't been copied to the phone yet. It will open when your PC is on.");
  chat = c; mode = c.mode; if (!quiet) go2(); else render(); showMode(); showSend();
}
function go2() { $("home").hidden = true; $("talk").hidden = false; render(); $("log").scrollTop = $("log").scrollHeight; }
function showMode() { for (const b of $("modes").children) b.ariaChecked = String(b.dataset.mode === mode); $("input").placeholder = { chat: "Ask anything", plan: "What should I plan?", build: "What should I build?" }[mode]; }
function showSend() { const b = busy(); $("send").classList.toggle("stop", b); $("send").ariaLabel = b ? "Stop" : "Send"; $("send").querySelector("path").setAttribute("d", b ? "M8 8h8v8H8z" : "M12 19V5M6 11l6-6 6 6"); }
function md(t) { const d = el("div", { className: "md" }); d.innerHTML = DOMPurify.sanitize(marked.parse(t, { breaks: true }), { FORBID_TAGS: ["style", "form", "input", "button", "iframe", "img"], FORBID_ATTR: ["style"] }); for (const a of d.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener noreferrer"; } return d; }
const DID = { write_file: "Saved", edit_file: "Edited", delete_file: "Deleted", read_file: "Read", run_command: "Ran", check_page: "Tested", web_search: "Searched for", fetch_page: "Read", search_files: "Searched files for", list_files: "Listed files", remember: "Remembered" };
function render() {
  if ($("talk").hidden && !chat) return; const log = $("log"), stick = log.scrollHeight - log.scrollTop - log.clientHeight < 120, ms = chat?.messages ?? [], out = [];
  $("title").textContent = chat?.title ?? "New chat"; $("result").hidden = !(chat?.files?.length); liveRing = live = null;
  ms.forEach((m, i) => {
    if (m.role === "tool") return; if (m.auto) { out.push(el("div", { className: "step bad", textContent: /check of/.test(m.content) ? "Found problems, fixing them" : /honesty/.test(m.content) ? "Asked the model for proof" : "Asked the model to continue" })); return; }
    if (m.role === "user") { const b = el("div", { className: "msg user" }); for (const d of m.images ?? []) b.append(el("img", { src: "data:image/jpeg;base64," + d, alt: "Your photo" })); if (m.shown ?? m.content) b.append(el("p", { textContent: m.shown ?? m.content })); out.push(b); return; }
    const b = el("div", { className: "msg" }); if (m.content) b.append(md(m.content));
    (m.tool_calls ?? []).forEach((t, k) => { const r = ms[i + 1 + k], a = t.function.arguments ?? {}, no = /^The user did not allow/.test(r?.content ?? ""); b.append(el("div", { className: "step" + (r?.role === "tool" && !r.ok ? " bad" : "") }, no ? "Did not run " : (DID[t.function.name] ?? t.function.name) + " ", el("b", { textContent: String(a.path ?? a.command ?? a.query ?? a.url ?? a.text ?? a.fact ?? "").slice(0, 120) }))); });
    for (const p of m.made ?? []) b.append(el("div", { className: "step" }, "Saved ", el("b", { textContent: p })));
    if (m.checked || m.check && !m.check.problems.length) b.append(el("div", { className: "step", textContent: `${m.checked ?? m.check.page} opened without errors` }));
    const pr = m.problems ?? m.check?.problems; if (pr?.length) b.append(el("div", { className: "step bad", textContent: "Still has problems: " + pr.join("; ") }));
    if (m.error) b.append(el("div", { className: "error", textContent: m.error }));
    if (!m.tool_calls) { const v = el("div", { className: "via" }, m.cloud ? "Made in the cloud" : m.stopped ? "Stopped" : ""); if (m.content) { const cp = el("button", { textContent: "Copy" }); tap(cp, async () => { nat ? await native("copy", { text: m.content }) : await navigator.clipboard.writeText(m.content); toast("Copied."); }); v.append(cp); } if (i === ms.length - 1 && !busy()) { const again = el("button", { textContent: "Try again" }); tap(again, retry); v.append(again); if (mode === "plan" && m.content) { const go = el("button", { textContent: "Build this plan" }); tap(go, async () => { await setMode("build"); await submit("Build this plan now."); }); v.append(go); } } b.append(v); }
    out.push(b);
  });
  for (const a of online ? chat?.approvals ?? [] : []) { const b = el("div", { className: "ok" }, el("b", { textContent: "Run this command on your PC?" }), el("pre", { textContent: a.command })), row = el("div"); for (const [t, v, k] of [["Run once", "once", "big"], ["Don't run", "deny", "pill"]]) { const x = el("button", { textContent: t, className: k }); tap(x, async () => { chat.approvals = chat.approvals.filter((y) => y.id !== a.id); render(); await call("approve", a.id, v); }); row.append(x); } b.append(row); out.push(b); }
  if (!ms.length) out.push(el("p", { className: "none", textContent: online ? "Your PC does the work. You can close the app and check back later." : "The cloud does the work until your PC is back. Keep the app open while it writes." }));
  if (busy()) { live = { body: el("div"), text: el("span", { textContent: status || "Working" }) }; const cv = el("canvas"); out.push(el("div", { className: "msg" }, live.body, el("div", { className: "live" }, cv, live.text))); liveRing = cv; if (cloudRun?.text) live.raw = cloudRun.text; }
  log.replaceChildren(...out); if (liveRing) { const r = makeRing(liveRing); liveRing = r; r.set(/Waiting/.test(status) ? "wait" : /Writ|Sav/.test(status) ? "write" : "think"); } if (live?.raw) drawLive(live.raw); if (stick) log.scrollTop = log.scrollHeight;
}
let drawing = false;
function drawLive(raw) { if (!live) return; live.raw = raw; if (drawing) return; drawing = true; setTimeout(() => { drawing = false; if (!live) return; const l = $("log"), stick = l.scrollHeight - l.scrollTop - l.clientHeight < 140, code = (live.raw.match(/```/g) ?? []).length % 2; const t = mode === "build" ? live.raw.replace(/```[\s\S]*?(```|$)/g, "") : live.raw; live.body.replaceChildren(md(t)); live.text.textContent = code && mode === "build" ? `Writing files, ${live.raw.split("\n").length} lines so far` : status; liveRing?.set?.("write"); if (stick) l.scrollTop = l.scrollHeight; }, 120); }
let refreshQueued = false;
function onEvent({ type, chatId, data }) {
  if (type === "chats") return void renderList(); if (type === "run_start") busyPc = chatId; if (type === "run_end") { busyPc = null; status = ""; ring.set("idle"); sync(); }
  const words = { run_start: "Loading the model", model_start: "Thinking", thinking: "Thinking", delta: "Writing", quiet: "Writing files, this can take several minutes", approval: "Waiting for your OK" }[type]; if (words) status = words;
  if (type === "tool_start") status = { write_file: "Saving ", edit_file: "Editing ", check_page: "Testing ", run_command: "Running ", web_search: "Searching the web " }[data.name] ? ({ write_file: "Saving ", edit_file: "Editing ", check_page: "Testing ", run_command: "Running ", web_search: "Searching the web " }[data.name] + (data.args?.path ?? "")).trim() : "Working";
  ring.set(busyPc ? (type === "approval" ? "wait" : /Writ|Sav/.test(status) ? "write" : "think") : "idle"); if (chat?.id !== chatId) return;
  if (type === "delta" && live) return drawLive((live.raw ?? "") + data); if (live && words) { live.text.textContent = status; liveRing?.set?.(/Writ/.test(status) ? "write" : "think"); }
  if (["run_start", "run_end", "message", "approval", "files"].includes(type) && !refreshQueued) { refreshQueued = true; setTimeout(async () => { refreshQueued = false; if (chat?.id === chatId && online) { try { chat = await pullChat(chatId); } catch { return; } render(); showSend(); } }, 180); }
}

// ---------- Sending ----------
async function setMode(m) { mode = m; prefs.set("mode", m); showMode(); if (chat) { chat.mode = m; await local.put(chat); if (online && !chat.dirty) await call("updateChat", chat.id, { mode: m }); render(); } }
async function submit(given) {
  if (busy() && !given) { if (cloudRun?.id === chat.id) cloudRun.ac.abort(); else await call("stop"); return; }
  const text = (given ?? $("input").value).trim(); if (!text && !photo) return;
  const usePc = online; if (!usePc && !cloudKey) { openSettings(); throw new Error("Connect your PC or add a free cloud key first."); } if (!usePc && cloudRun) throw new Error("The cloud is still working on another chat.");
  if (chat?.dirty && usePc) await sync();
  if (usePc) {
    if (!chat) { const id = await call("newChat", { mode }); chat = { id, title: "New chat", mode, messages: [], files: [] }; }
    await call("send", chat.id, text, photo ? [{ kind: "image", name: "Photo", data: photo }] : []); busyPc = chat.id; status = "Loading the model"; clear(given); chat = await pullChat(chat.id); render(); showSend();
  } else {
    if (!chat) chat = { id: uuid(), title: text.split(/\s+/).slice(0, 7).join(" ").slice(0, 60) || "Photo", mode, created: Date.now(), messages: [], files: [] };
    if (chat.stub) throw new Error("This chat isn't on the phone yet. Start a new one, or wait for your PC.");
    chat.messages.push({ id: uuid(), ts: Date.now(), role: "user", content: text, shown: text, ...(photo && { images: [photo] }) }); chat.updated = Date.now(); chat.dirty = true; await local.put(chat); clear(given); cloudTurn(chat).catch((e) => toast(e.message));
  }
  $("log").scrollTop = $("log").scrollHeight; native("haptic");
}
function clear(given) { if (!given) $("input").value = ""; photo = null; $("chips").replaceChildren(); grow(); }
async function retry() { const i = chat.messages.findLastIndex((m) => m.role === "user" && !m.auto); if (i < 0) return; if (online && !chat.dirty) { await call("regenerate", chat.id); busyPc = chat.id; chat = await pullChat(chat.id); render(); showSend(); return; } if (!cloudKey) throw new Error("Add a free cloud key in Settings first."); if (online) { await sync(); return retry(); } const cut = chat.messages.slice(i + 1); if (cut.some((m) => !m.cloud && !m.error)) throw new Error("This reply came from your PC. Send a new message instead."); chat.messages.length = i + 1; cloudTurn(chat).catch((e) => toast(e.message)); }
function grow() { const i = $("input"); i.style.height = "auto"; i.style.height = i.scrollHeight + "px"; }
$("input").addEventListener("input", grow); tap($("send"), () => submit());
for (const b of $("modes").children) tap(b, () => setMode(b.dataset.mode));
tap($("photo"), () => $("file").click());
$("file").addEventListener("change", async () => { const f = $("file").files[0]; $("file").value = ""; if (!f) return; try { const u = URL.createObjectURL(f), im = new Image(); im.src = u; await im.decode(); const k = Math.min(1, 1280 / Math.max(im.width, im.height)), c = el("canvas", { width: im.width * k, height: im.height * k }); c.getContext("2d").drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(u); photo = c.toDataURL("image/jpeg", 0.82).split(",")[1]; const x = el("button", { textContent: "✕", ariaLabel: "Remove photo" }); tap(x, () => { photo = null; $("chips").replaceChildren(); }); $("chips").replaceChildren(el("span", {}, "Photo", x)); } catch { toast("That photo could not be opened."); } });

// ---------- Sheets ----------
function sheet(...kids) { $("sheetBody").replaceChildren(...kids); if (!$("sheet").open) $("sheet").showModal(); }
$("sheet").addEventListener("click", (e) => { if (e.target === $("sheet")) $("sheet").close(); });
const button = (t, f, c = "pill") => { const b = el("button", { textContent: t, className: c }); tap(b, f); return b; };
function openSettings() {
  const code = el("input", { placeholder: "Paste the code from your PC", autocapitalize: "off", autocomplete: "off", spellcheck: false, ariaLabel: "PC code" }), key = el("input", { type: "password", placeholder: cloudKey ? "Saved. Paste a new key to replace it" : "Paste your OpenRouter key", autocomplete: "off", ariaLabel: "OpenRouter key" }), sel = el("select", { ariaLabel: "Free cloud model" }, el("option", { value: "", textContent: "Best free model available" }));
  loadFree().then((l) => { sel.append(...l.map((m) => el("option", { value: m.id, textContent: m.name }))); sel.value = prefs.get("cloudModel", ""); }).catch(() => {}); sel.onchange = () => prefs.set("cloudModel", sel.value);
  sheet(el("h2", { textContent: "Settings" }),
    el("h3", { textContent: "Your PC" }), el("p", { textContent: online ? "Connected through Tailscale." : pc ? "Paired, but your PC can't be reached right now." : "On your PC, open Unchained → Settings → Phone and scan the code, or paste it here." }), code, button("Connect", async () => { await pair(code.value); openSettings(); }), ...(pc ? [button("Forget this PC", async () => { events?.abort(); events = null; pc = null; online = false; await secret.set("pc", ""); showLink(); openSettings(); }, "pill danger")] : []),
    el("h3", { textContent: "Free cloud, for when your PC is off" }), el("p", { textContent: "Uses free models on OpenRouter, with a daily limit. This app only allows models that cost nothing. These models have their own rules, and the companies running them may store what you send, so keep private things for your PC." }), key, button("Save key", async () => { if (!/^sk-or-\S{10,}$/.test(key.value.trim())) throw new Error("That doesn't look like an OpenRouter key. It starts with sk-or-."); cloudKey = key.value.trim(); await secret.set("cloud", cloudKey); showLink(); toast("Cloud key saved."); openSettings(); }), button("Get a free key", () => window.open("https://openrouter.ai/settings/keys", "_blank")), ...(cloudKey ? [button("Remove key", async () => { cloudKey = ""; await secret.set("cloud", ""); showLink(); openSettings(); }, "pill danger")] : []), sel,
    button("Done", () => $("sheet").close(), "big"));
}
tap($("gear"), openSettings); tap($("link"), async () => { if (!pc && !cloudKey) return openSettings(); await check(); toast(online ? "Connected to your PC." : cloudKey ? "Your PC can't be reached, so the cloud is used." : "Your PC can't be reached."); });
tap($("more"), () => { if (!chat) return; const name = el("input", { value: chat.title, ariaLabel: "Chat name" }), id = chat.id; const upd = async (p) => { Object.assign(chat, p); await local.put(chat); if (online && !chat.dirty) await call("updateChat", id, p); render(); $("sheet").close(); };
  sheet(el("h2", { textContent: "This chat" }), name, button("Rename", () => name.value.trim() && upd({ title: name.value.trim() })), button(chat.pinned ? "Unpin" : "Pin", () => upd({ pinned: !chat.pinned })), button("Delete", (e) => { if (e.target.textContent === "Delete") { e.target.textContent = "Delete for good?"; return; } return (async () => { if (cloudRun?.id === id) cloudRun.ac.abort(); await local.del(id); if (online) await call("deleteChat", id); else prefs.set("deletes", [...prefs.get("deletes", []), id]); $("sheet").close(); go("home"); })(); }, "pill danger"), button("Done", () => $("sheet").close(), "big")); });
tap($("back"), () => go("home")); tap($("new"), () => { chat = null; $("home").hidden = true; $("talk").hidden = false; showMode(); render(); showSend(); $("input").focus(); });
tap($("result"), openResult); tap($("closeShow"), () => { $("show").hidden = true; $("frame").src = "about:blank"; }); tap($("code"), () => showResult($("code").textContent === "Code")); $("pages").addEventListener("change", () => showResult(false).catch((e) => toast(e.message)));
$("search").addEventListener("input", () => renderList());

// ---------- Self-update: newer screens come from the PC ----------
async function updateSelf() {
  if (!nat) return; const have = await native("bundleVersion"), b = await req("/api/bundle", null, 30000); if (b.version === have) return;
  await native("saveBundle", { version: b.version, files: b.files });
  if (!chat && !cloudRun && !$("sheet").open) location.reload(); else toast("App updated. It applies next time you open it.");
}
window.unchainedPair = (code) => pair(code).then(() => $("sheet").close()).catch((e) => toast(e.message));

(async () => {
  try { pc = JSON.parse(await secret.get("pc") || "null"); } catch {} cloudKey = await secret.get("cloud");
  showMode(); showLink(); await renderList(); native("booted");
  if (location.hash.length > 20) { const h = location.hash.slice(1); history.replaceState(null, "", location.pathname); await pair(h).catch((e) => toast(e.message)); }
  await check(); setInterval(check, 6000); document.addEventListener("visibilitychange", check); addEventListener("online", check); if (!pc && !cloudKey) openSettings();
})();
