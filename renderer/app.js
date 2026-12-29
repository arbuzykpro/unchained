"use strict";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const markRing = makeRing($("mark")); let bigRing = null;
const ringState = (s) => { markRing.set(s); bigRing?.set(s); live?.ring?.set(s); };
let S = {}, chat = null, live = null, attached = [], models = [], mode = "build", projectId = null, busyChat = null, tab = "preview", currentFile = null, tick = null, slashIdx = 0, statusText = "";

let toastTimer;
function toast(t) { const b = $("toast"), d = document.querySelector("dialog[open]"); (d || document.body).append(b); b.textContent = t; b.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { b.hidden = true; }, 5000); }
async function call(name, ...a) { const r = await window.api.call(name, ...a); if (r.error) { toast(r.error); throw new Error(r.error); } return r.ok; }
const on = (id, ev, f) => $(id).addEventListener(ev, async (e) => { try { await f(e); } catch (err) { console.warn(err.message); } });

// ---------- Text ----------
function md(text) {
  const d = el("div", { className: "md" });
  d.innerHTML = DOMPurify.sanitize(marked.parse(text, { breaks: true }), { FORBID_TAGS: ["style", "form", "input", "button", "iframe"], FORBID_ATTR: ["style"] });
  for (const img of d.querySelectorAll("img")) if (!img.src.startsWith("data:")) img.replaceWith(el("a", { href: img.src, textContent: img.alt || "Image link" }));
  for (const c of d.querySelectorAll("pre code")) {
    const lang = [...c.classList].find((x) => x.startsWith("language-"))?.slice(9), raw = c.textContent;
    highlight(c, raw, lang);
    c.parentElement.append(el("button", { textContent: "Copy", onclick: (e) => copy(raw, e.target) }));
  }
  return d;
}
function highlight(node, raw, lang) { if (raw.length < 60000 && hljs.getLanguage(lang)) node.innerHTML = hljs.highlight(raw, { language: lang }).value; else node.textContent = raw; }
async function copy(t, b) { await call("copy", t); const o = b.textContent; b.textContent = "Copied"; setTimeout(() => { b.textContent = o; }, 1200); }
function speak(t, b) {
  if (speechSynthesis.speaking) { speechSynthesis.cancel(); return; }
  const u = new SpeechSynthesisUtterance(t.replace(/```[\s\S]*?```/g, " code block ").replace(/[*_`#>|]/g, ""));
  u.onend = u.onerror = () => { b.textContent = "Read aloud"; }; b.textContent = "Stop reading"; speechSynthesis.speak(u);
}

// ---------- Messages ----------
const LABEL = { write_file: ["Saved", "Saving"], edit_file: ["Edited", "Editing"], delete_file: ["Deleted", "Deleting"], read_file: ["Read", "Reading"], list_files: ["Listed the files", "Listing the files"], search_files: ["Searched files for", "Searching files for"], run_command: ["Ran", "Running"], check_page: ["Opened and tested", "Opening and testing"], web_search: ["Searched the web for", "Searching the web for"], fetch_page: ["Read page", "Reading page"], remember: ["Remembered", "Remembering"] };
const subject = (a = {}) => String(a.path ?? a.command ?? a.query ?? a.url ?? a.text ?? a.fact ?? "").slice(0, 140);
function stepNode(tc, res) {
  const { name, arguments: a = {} } = tc.function;
  const problem = name === "check_page" && /^PROBLEMS/.test(res?.content ?? "") || /^Exit code [1-9-]/.test(res?.content ?? "");
  const refused = name === "run_command" && /^The user did not allow/.test(res?.content ?? "");
  const n = el("div", { className: "step " + (!res || refused ? "" : res.ok && !problem ? "ok" : "bad") });
  const head = el("span", {}, res && !res.ok ? "Failed: " : "", refused ? "Did not run " : ((LABEL[name] ?? [name, name])[res ? 0 : 1]) + " ", el("b", { textContent: subject(a) }));
  const more = [a.content, a.old_text && `- ${a.old_text}\n\n+ ${a.new_text}`, a.script && "Test script:\n" + a.script, res && name !== "write_file" && res.content, res && !res.ok && res.content].filter(Boolean);
  n.append(el("details", {}, el("summary", {}, head), ...[...new Set(more)].map((t) => el("pre", { textContent: t }))));
  return n;
}
function render() {
  const log = $("log"), stick = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
  log.replaceChildren();
  if (!chat?.messages.length) { log.append(startScreen()); return; }
  const ms = chat.messages, lastA = ms.findLastIndex((m) => m.role === "assistant"), lastU = ms.findLastIndex((m) => m.role === "user" && !m.auto);
  ms.forEach((m, i) => {
    if (m.role === "tool") return;
    if (m.auto) { log.append(el("div", { className: "step bad" }, el("details", {}, el("summary", { textContent: /check of/.test(m.content) ? "Found problems, fixing them" : /honesty/.test(m.content) ? "Asked the model for proof" : "Asked the model to continue" }), el("pre", { textContent: m.content })))); return; }
    if (m.role === "user") { log.append(userNode(m)); return; }
    const box = el("div", { className: "msg bot" });
    if (m.thinking) box.append(el("details", {}, el("summary", { textContent: "Thinking" }), el("div", { className: "think", textContent: m.thinking })));
    if (m.content) box.append(md(m.content));
    if (m.cloud) box.append(el("p", { className: "none", textContent: "Made in the cloud from your phone." }));
    if (m.stopped) box.append(el("p", { className: "none", textContent: "Stopped." }));
    if (m.error) box.append(el("div", { className: "error", textContent: m.error }));
    (m.tool_calls ?? []).forEach((tc, k) => box.append(stepNode(tc, ms[i + 1 + k]?.role === "tool" ? ms[i + 1 + k] : null)));
    if (m.check) box.append(el("p", { className: m.check.problems.length ? "badtext" : "good", textContent: m.check.problems.length ? `${m.check.page} still has problems: ${m.check.problems.join("; ")}` : `${m.check.page} opened without errors${m.check.tried ? `, and ${m.check.tried === 1 ? "its one control was" : m.check.tried + " controls were"} tried` : ""}.` }));
    if (m.untested?.length) box.append(el("p", { className: "badtext", textContent: `Not tested: ${m.untested.join(", ")}. Nothing has run ${m.untested.length > 1 ? "these files" : "this file"}, so it may not work.` }));
    if (!m.tool_calls && busyChat !== chat.id || m.checkpoint) {
      const t = el("div", { className: "tools" });
      if (m.content) { t.append(el("button", { textContent: "Copy", onclick: (e) => copy(m.content, e.target) })); t.append(el("button", { textContent: "Read aloud", onclick: (e) => speak(m.content, e.target) })); }
      if (i === lastA && i > lastU) t.append(el("button", { textContent: "Try again", onclick: () => call("regenerate", chat.id).catch(() => {}) }));
      if (m.checkpoint) t.append(el("button", { textContent: m.undone ? "Redo file changes" : "Undo file changes", title: (m.changed ?? []).join(", "), onclick: async () => { const u = await call("undo", chat.id, m.id).catch(() => null); if (u !== null) { toast(u ? "File changes undone." : "File changes restored."); await reload(); } } }));
      if (chat.mode === "plan" && i === lastA && m.content) t.append(el("button", { textContent: "Build this plan", onclick: async () => { await setMode("build"); await call("send", chat.id, "Build this plan now.").catch(() => {}); } }));
      if (m.stats?.speed) t.append(el("span", { textContent: `${m.stats.speed.toFixed(0)} tokens/s · ${Math.min(100, Math.round(100 * m.stats.context / S.numCtx))}% of memory used` }));
      box.append(t);
    }
    if (box.childNodes.length) log.append(box);
  });
  for (const a of chat.approvals ?? []) log.append(approvalNode(a));
  live = null;
  if (busyChat === chat.id) {
    live = { thinkBox: el("details", { hidden: true }, el("summary", { textContent: "Thinking…" })), think: el("div", { className: "think" }), text: "", body: el("div"), busy: el("div", { className: "busy", textContent: statusText || "Working" }) };
    const cv = el("canvas", { className: "liveRing" }); live.thinkBox.append(live.think); log.append(el("div", { className: "msg bot" }, live.thinkBox, live.body, el("div", { className: "busyRow" }, cv, live.busy))); live.ring = makeRing(cv); ringState(ringFor(statusText));
  }
  if (stick) log.scrollTop = log.scrollHeight;
}
function userNode(m) {
  const box = el("div", { className: "msg user" }), shown = m.shown ?? m.content;
  if (m.images?.length) box.append(el("div", { className: "thumbs" }, ...m.images.map((d) => el("img", { src: "data:image/png;base64," + d, alt: "Attached image" }))));
  if (shown) box.append(el("div", { className: "body", textContent: shown }));
  if (m.names?.length) box.append(el("div", { className: "names", textContent: m.names.join(", ") }));
  if (busyChat !== chat.id) box.append(el("div", { className: "tools" }, el("button", { textContent: "Copy", onclick: (e) => copy(shown, e.target) }), el("button", { textContent: "Edit", onclick: async () => { const v = await ask("Edit message", "Send again", [{ key: "text", label: "Everything after this message is replaced. Files already made stay as they are.", value: shown, area: true }]); if (v) call("editMessage", chat.id, m.id, v.text).catch(() => {}); } })));
  return box;
}
function approvalNode(a) {
  const n = el("div", { className: "approve" }, el("b", { textContent: "Run this command on your PC?" }), el("pre", { textContent: a.command }));
  const answer = async (v) => { n.remove(); chat.approvals = chat.approvals.filter((x) => x.id !== a.id); await call("approve", a.id, v); };
  n.append(el("div", { className: "row" }, el("button", { className: "primary", textContent: "Run once", onclick: () => answer("once") }), el("button", { textContent: "Always in this chat", title: "Until you close the app", onclick: () => answer("always") }), el("button", { textContent: "Don't run", onclick: () => answer("deny") })));
  return n;
}
function startScreen() {
  const cv = el("canvas", { className: "hero" }); setTimeout(() => { bigRing = makeRing(cv); bigRing.set(busyChat ? "think" : "idle"); });
  const ideas = ["Build a pomodoro timer with a task list", "Build a snake game with levels and high scores", "Build a budget tracker with a chart", "Build a drawing app with layers and undo"];
  return el("div", { className: "start" }, cv, el("h2", { textContent: "What do you want to make?" }), el("p", { textContent: "Describe it. The files get created, opened and tested on your PC." }), el("div", { className: "ideas" }, ...ideas.map((t) => el("button", { textContent: t, onclick: () => { $("input").value = t; grow(); $("input").focus(); } }))));
}

// ---------- Sidebar ----------
async function refreshChats() {
  const list = await call("listChats", $("search").value), shown = list.filter((c) => !projectId || c.projectId === projectId);
  $("chats").replaceChildren(...shown.map((c) => item((c.pinned ? "★ " : "") + c.title, c.id === chat?.id, () => open(c.id), () => [
    ["Rename", async () => { const v = await ask("Rename chat", "Rename", [{ key: "t", label: "Name", value: c.title }]); if (v?.t.trim()) { await call("updateChat", c.id, { title: v.t.trim() }); if (chat?.id === c.id) await reload(); refreshChats(); } }],
    [c.pinned ? "Unpin" : "Pin", async () => { await call("updateChat", c.id, { pinned: !c.pinned }); refreshChats(); }],
    ["Delete", async () => { if (await ask("Delete this chat?", "Delete", [], "The chat is removed for good. Files it created stay on your PC.")) { await call("deleteChat", c.id); if (chat?.id === c.id) blank(); refreshChats(); } }],
  ])));
  if (!shown.length) $("chats").append(el("div", { className: "none", textContent: $("search").value ? "No chats match." : "No chats yet." }));
}
function item(label, active, click, menu) {
  return el("div", { className: "item" + (active ? " on" : "") }, el("button", { textContent: label, title: label, onclick: click }), el("button", { className: "more", textContent: "⋯", ariaLabel: "More for " + label, onclick: (e) => popup(e.target, menu()) }));
}
function popup(anchor, entries) {
  document.querySelector(".menu")?.remove();
  const r = anchor.getBoundingClientRect(), m = el("div", { className: "menu" }, ...entries.map(([t, f]) => el("button", { textContent: t, onclick: () => { m.remove(); Promise.resolve(f()).catch(() => {}); } })));
  document.body.append(m); m.style.left = Math.min(r.left, innerWidth - 160) + "px"; m.style.top = Math.min(r.bottom, innerHeight - m.offsetHeight - 8) + "px"; m.querySelector("button").focus();
}
document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".menu,.more")) document.querySelector(".menu")?.remove(); });
function renderProjects() {
  $("projects").replaceChildren(...S.projects.map((p) => item(p.name, p.id === projectId, () => { projectId = projectId === p.id ? null : p.id; renderProjects(); blank(); refreshChats(); }, () => [["Edit", () => editProject(p)], ["Remove", async () => { if (await ask("Remove this project?", "Remove", [], "Its chats and files are kept.")) { S.projects = await call("deleteProject", p.id); if (projectId === p.id) projectId = null; renderProjects(); refreshChats(); } }]])));
  if (!S.projects.length) $("projects").append(el("div", { className: "none", textContent: "Group chats around one folder." }));
  $("chatsHead").textContent = projectId ? "Chats in " + S.projects.find((p) => p.id === projectId)?.name : "Chats";
}
async function editProject(p = {}) {
  const v = await ask(p.id ? "Edit project" : "New project", "Save", [{ key: "name", label: "Name", value: p.name ?? "" }, { key: "folder", label: "Folder", value: p.folder ?? "", folder: true }, { key: "instructions", label: "Instructions for this project", value: p.instructions ?? "", area: true }]);
  if (v) { S.projects = await call("saveProject", { ...p, ...v }); renderProjects(); }
}
function ask(title, ok, fields = [], note = "") {
  const d = $("ask"), inputs = {};
  $("askTitle").textContent = title; $("askOk").textContent = ok;
  $("askBody").replaceChildren(...(note ? [el("p", { textContent: note })] : []), ...fields.map((f) => {
    const i = inputs[f.key] = el(f.area ? "textarea" : "input", { value: f.value, rows: 5, readOnly: !!f.folder });
    return el("label", {}, f.label, f.folder ? el("span", { className: "inline" }, i, el("button", { type: "button", textContent: "Choose", onclick: async () => { const r = await call("chooseFolder"); if (r) i.value = r; } })) : i);
  }));
  d.returnValue = ""; d.showModal(); (Object.values(inputs)[0] ?? $("askOk")).focus();
  return new Promise((res) => d.addEventListener("close", () => res(d.returnValue === "ok" ? Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])) : null), { once: true }));
}
$("ask").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); $("askOk").click(); } });

// ---------- Opening chats ----------
async function open(id) { speechSynthesis.cancel(); chat = await call("getChat", id); mode = chat.mode; currentFile = null; showMode(); render(); $("log").scrollTop = $("log").scrollHeight; $("title").textContent = chat.title; refreshChats(); await refreshFiles(true); if (chat.root && pages().length) showPane(true); updateSend(); }
async function reload() { if (!chat) return; const c = await call("getChat", chat.id); if (c.id === chat?.id) { chat = c; $("title").textContent = c.title; render(); await refreshFiles(true); } }
function blank() { chat = null; files = []; currentFile = null; $("title").textContent = "New chat"; render(); refreshFiles(); showPane(false); updateSend(); refreshChats(); $("input").focus(); }
async function ensureChat() { if (!chat) { const id = await call("newChat", { mode, projectId }); chat = await call("getChat", id); } return chat.id; }
async function setMode(m) { mode = m; showMode(); if (chat) { chat.mode = m; await call("updateChat", chat.id, { mode: m }); } }
function showMode() { for (const b of $("modes").children) { b.ariaChecked = String(b.dataset.mode === mode); b.tabIndex = b.dataset.mode === mode ? 0 : -1; } $("input").placeholder = { chat: "Ask anything", plan: "What should I plan?", build: "What should I build?" }[mode]; }

// ---------- Result pane ----------
let files = [];
const pages = () => files.filter((f) => /\.html?$/i.test(f.path)).map((f) => f.path);
async function refreshFiles(reloadFrame) {
  files = chat ? await call("files", chat.id) : [];
  const ps = pages(), was = $("page").value;
  $("page").replaceChildren(...ps.map((p) => el("option", { value: p, textContent: p })));
  $("page").value = ps.includes(was) ? was : ps.find((p) => p === "index.html") ?? ps[0] ?? "";
  $("noPreview").hidden = !!ps.length; $("frame").hidden = !ps.length;
  for (const b of ["reload", "browser"]) $(b).disabled = !ps.length;
  $("explorer").disabled = !chat?.root && !files.length;
  if (reloadFrame) await loadFrame();
  if (!files.some((f) => f.path === currentFile)) currentFile = files.find((f) => f.path === "index.html")?.path ?? files[0]?.path ?? null;
  $("tree").replaceChildren(...files.map((f) => el("button", { textContent: f.path, title: `${f.path}, ${f.size.toLocaleString()} bytes`, className: f.path === currentFile ? "on" : "", onclick: () => { currentFile = f.path; refreshFiles(); } })));
  if (tab === "files") await showFile();
}
async function loadFrame() { const p = $("page").value; $("frame").src = p && chat ? (await call("preview", chat.id, p)) + "?t=" + Date.now() : "about:blank"; }
async function showFile() { $("viewName").textContent = currentFile ?? "No files yet"; const t = currentFile ? await call("readFile", chat.id, currentFile) : ""; const ext = currentFile?.split(".").pop(); highlight($("code"), t, { js: "javascript", html: "xml", htm: "xml", py: "python", ts: "typescript", ps1: "powershell", md: "markdown" }[ext] ?? ext); }
function showPane(v) { $("pane").hidden = !v; document.body.classList.toggle("pane", v); }
function setTab(t) { tab = t; for (const b of $("tabs").children) b.ariaSelected = String(b.dataset.tab === t); $("previewTab").hidden = t !== "preview"; $("filesTab").hidden = t !== "files"; if (t === "files") showFile().catch(() => {}); }

// ---------- Composer ----------
function grow() { const i = $("input"); i.style.height = "auto"; i.style.height = i.scrollHeight + "px"; }
function updateSend() { const mine = busyChat && busyChat === chat?.id; $("send").textContent = mine ? "Stop" : "Send"; $("send").disabled = !!busyChat && !mine; if (!busyChat) $("status").textContent = ""; else if (!mine) $("status").textContent = "Busy in another chat"; }
function renderAttached() { $("attached").replaceChildren(...attached.map((a, i) => el("span", { className: "chip" }, a.name, el("button", { textContent: "✕", ariaLabel: "Remove " + a.name, onclick: () => { attached.splice(i, 1); renderAttached(); } })))); }
async function submit() {
  if (busyChat) { if (busyChat === chat?.id) await call("stop"); return; }
  const text = $("input").value;
  if (!text.trim() && !attached.length) return;
  const id = await ensureChat();
  await call("send", id, text, attached);
  $("input").value = ""; attached = []; renderAttached(); grow();
  await reload(); $("log").scrollTop = $("log").scrollHeight; refreshChats();
}
function slashMatches() { const m = $("input").value.match(/^\/([\w-]*)$/); return m ? S.prompts.filter((p) => p.name.startsWith(m[1].toLowerCase())) : []; }
function renderSlash() { const l = slashMatches(); $("slash").hidden = !l.length; slashIdx = Math.min(slashIdx, Math.max(0, l.length - 1)); $("slash").replaceChildren(...l.map((p, i) => el("button", { role: "option", className: i === slashIdx ? "on" : "", onclick: () => useSlash(p) }, el("b", { textContent: "/" + p.name + " " }), el("span", { textContent: p.text })))); }
function useSlash(p) { $("input").value = p.text; $("slash").hidden = true; grow(); $("input").focus(); }
on("input", "input", () => { grow(); slashIdx = 0; renderSlash(); });
on("input", "keydown", async (e) => {
  const l = $("slash").hidden ? [] : slashMatches();
  if (l.length && ["ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); slashIdx = (slashIdx + (e.key === "ArrowDown" ? 1 : -1) + l.length) % l.length; return renderSlash(); }
  if (l.length && ["Enter", "Tab"].includes(e.key)) { e.preventDefault(); return useSlash(l[slashIdx]); }
  if (l.length && e.key === "Escape") { e.stopPropagation(); $("slash").hidden = true; return; }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busyChat) await submit(); }
});
on("input", "paste", async (e) => {
  for (const f of e.clipboardData.files) if (f.type.startsWith("image/")) { e.preventDefault(); const data = await new Promise((r) => { const x = new FileReader(); x.onload = () => r(x.result.split(",")[1]); x.readAsDataURL(f); }); attached.push({ kind: "image", name: f.name || "Pasted image", data }); renderAttached(); }
});
document.addEventListener("dragover", (e) => { e.preventDefault(); $("composer").classList.add("drop"); });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("composer").classList.remove("drop"); });
document.addEventListener("drop", async (e) => { e.preventDefault(); $("composer").classList.remove("drop"); const ps = [...e.dataTransfer.files].map((f) => window.api.filePath(f)).filter(Boolean); if (ps.length) { attached.push(...await call("attachPaths", ps).catch(() => [])); renderAttached(); } });
on("send", "click", submit);
on("attach", "click", async () => { attached.push(...await call("attach")); renderAttached(); });
on("folder", "click", async () => { const id = await ensureChat(); if (await call("chooseFolder", id)) { await reload(); showPane(true); toast("This chat now works in " + chat.root); } });
for (const b of $("modes").children) b.addEventListener("click", () => setMode(b.dataset.mode).catch(() => {}));
on("modes", "keydown", async (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; const l = ["chat", "plan", "build"]; await setMode(l[(l.indexOf(mode) + d + 3) % 3]); $("modes").querySelector("[aria-checked=true]").focus(); });

// ---------- Header, pane and keys ----------
on("new", "click", blank);
on("search", "input", refreshChats);
on("addProject", "click", () => editProject());
on("toggleSide", "click", () => { $("side").hidden = !$("side").hidden; });
on("togglePane", "click", () => showPane($("pane").hidden));
on("exportBtn", "click", async () => { if (!chat?.messages.length) return toast("There is nothing to export yet."); if (await call("exportChat", chat.id)) toast("Chat exported."); });
on("reload", "click", loadFrame); on("page", "change", loadFrame);
on("browser", "click", () => call("openInBrowser", chat.id, $("page").value));
on("explorer", "click", () => call("openFolder", chat.id));
on("copyFile", "click", async (e) => { if (currentFile) await copy(await call("readFile", chat.id, currentFile), e.target); });
for (const b of $("tabs").children) b.addEventListener("click", () => setTab(b.dataset.tab));
$("grip").addEventListener("pointerdown", (e) => { $("grip").setPointerCapture(e.pointerId); $("frame").style.pointerEvents = "none"; const mv = (ev) => { $("pane").style.width = Math.max(320, innerWidth - ev.clientX) + "px"; }; $("grip").addEventListener("pointermove", mv); $("grip").addEventListener("pointerup", () => { $("grip").removeEventListener("pointermove", mv); $("frame").style.pointerEvents = ""; }, { once: true }); });
document.addEventListener("click", (e) => { const a = e.target.closest("a[href]"); if (a) { e.preventDefault(); call("openLink", a.href).catch(() => {}); } });
document.addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open]")) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey && !e.altKey && !e.shiftKey && "nkbp".includes(k) && k.length === 1) { e.preventDefault(); if (k === "n") blank(); if (k === "k") { $("side").hidden = false; $("search").focus(); } if (k === "b") $("toggleSide").click(); if (k === "p") $("togglePane").click(); }
  if (e.key === "Escape") { if (document.querySelector(".menu")) document.querySelector(".menu").remove(); else if (busyChat && busyChat === chat?.id) call("stop").catch(() => {}); }
});

// ---------- Settings ----------
async function refreshModels() {
  $("ollamaState").textContent = "Checking the model service…";
  const st = await call("status"); models = st.models;
  $("ollamaState").replaceChildren(st.running ? "Ollama is running. Models run on this PC, for free." : st.installed ? "Ollama did not start. Restart your PC and try again." : "Ollama is not installed. ", ...(st.running || st.installed ? [] : [el("button", { textContent: "Get Ollama", onclick: () => call("getOllama") })]));
  $("models").replaceChildren(...models.map((m) => { const r = el("input", { type: "radio", name: "model", checked: m.name === S.model, onchange: () => save({ model: m.name }) }); return el("div", { className: "model" }, el("label", {}, r, " " + m.name), el("span", { textContent: (m.size / 1e9).toFixed(1) + " GB" }), el("button", { className: "ghost", textContent: "Delete", onclick: async (e) => { if (e.target.textContent !== "Delete for good?") { e.target.textContent = "Delete for good?"; return; } await call("deleteModel", m.name).catch(() => {}); refreshModels(); } })); }));
  const missing = !st.running || !models.some((m) => m.name === S.model);
  $("banner").hidden = !missing;
  if (missing) $("banner").replaceChildren(st.running ? `The model ${S.model} is not downloaded.` : "The model service is not running.", el("button", { textContent: "Fix in settings", onclick: () => openSettings("model") }));
}
async function save(patch) { Object.assign(S, await call("saveSettings", patch)); showModel(); if ("model" in patch) refreshModels().catch(() => {}); }
function showModel() { $("modelBtn").textContent = S.model.split("/").pop(); $("modelBtn").title = S.model; }
function settingsTab(t) { for (const b of $("setTabs").children) b.ariaSelected = String(b.dataset.s === t); for (const p of $("settings").querySelectorAll("[data-page]")) p.hidden = p.dataset.page !== t; }
async function openSettings(t = "model") {
  const fresh = await call("init"); S = { ...S, ...fresh.settings, memory: fresh.memory };
  for (const k of ["thinking", "autoFix", "web", "autoRun", "useMemory", "boost", "autoUpdate"]) $(k).checked = S[k];
  for (const k of ["theme", "instructions", "temperature"]) $(k).value = S[k];
  $("numCtx").value = S.numCtx; $("tempOut").textContent = S.temperature; $("projectsDir").value = fresh.projectsDir; $("memory").value = S.memory.join("\n"); $("pullName").value ||= S.model;
  S.version = fresh.version; showPhone(await call("phone")); showUpdate(await call("updateState")); renderPrompts(); settingsTab(t); if (!$("settings").open) $("settings").showModal(); await refreshModels();
}
function renderPrompts() {
  $("promptList").replaceChildren(...S.prompts.map((p, i) => {
    const n = el("input", { value: p.name, ariaLabel: "Shortcut name" }), t = el("textarea", { value: p.text, rows: 2, ariaLabel: "Shortcut text" });
    const store = () => { S.prompts[i] = { name: n.value.toLowerCase().replace(/[^\w-]/g, "") || "shortcut", text: t.value }; n.value = S.prompts[i].name; save({ prompts: S.prompts }); };
    n.onchange = t.onchange = store;
    return el("div", { className: "prompt" }, n, t, el("button", { className: "icon", textContent: "✕", ariaLabel: "Remove " + p.name, onclick: async () => { await save({ prompts: S.prompts.filter((_, k) => k !== i) }); renderPrompts(); } }));
  }));
}
for (const k of ["thinking", "autoFix", "web", "autoRun", "useMemory", "boost", "autoUpdate"]) on(k, "change", (e) => save({ [k]: e.target.checked }));
on("theme", "change", (e) => save({ theme: e.target.value })); on("instructions", "change", (e) => save({ instructions: e.target.value }));
on("numCtx", "change", (e) => save({ numCtx: +e.target.value })); on("temperature", "input", (e) => { $("tempOut").textContent = e.target.value; }); on("temperature", "change", (e) => save({ temperature: +e.target.value }));
on("saveMemory", "click", async () => { S.memory = await call("saveMemory", $("memory").value.split("\n")); $("memory").value = S.memory.join("\n"); toast("Memory saved."); });
on("addPrompt", "click", async () => { await save({ prompts: [...S.prompts, { name: "new", text: "" }] }); renderPrompts(); });
on("pickDir", "click", async () => { const d = await call("chooseFolder"); if (d) { await save({ projectsDir: d }); $("projectsDir").value = d; } });
on("pullBtn", "click", async () => { $("pullBox").hidden = false; $("pullBtn").disabled = true; $("pullText").textContent = "Starting…"; try { await call("pull", $("pullName").value); toast("Model downloaded."); } finally { $("pullBox").hidden = true; $("pullBtn").disabled = false; refreshModels(); } });
on("pullCancel", "click", () => call("cancelPull"));
for (const b of $("setTabs").children) b.addEventListener("click", () => settingsTab(b.dataset.s));
on("openSettings", "click", () => openSettings()); on("modelBtn", "click", () => openSettings("model"));

function showPhone(p) {
  $("phoneOn").checked = p.on; $("phoneCode").hidden = !p.on || !!p.error;
  $("phoneState").textContent = p.error ? "Tailscale could not share the connection: " + p.error : p.on ? (p.connected ? `${p.connected} ${p.connected === 1 ? "phone is" : "phones are"} connected now.` : "Ready. No phone is connected right now.") : "Off.";
  if (!p.on) return; phone = p;
  const q = qrcode(0, "M"); q.addData("unchained://pair?code=" + p.code); q.make(); const img = new Image(); img.alt = "Code to connect your iPhone"; img.src = q.createDataURL(5, 10); $("qr").replaceChildren(img);
}
let phone = null;
on("phoneOn", "change", async (e) => { $("phoneState").textContent = "One moment…"; try { showPhone(await call("setPhone", e.target.checked)); setTimeout(async () => showPhone(await call("phone")), 2500); } catch (err) { $("phoneOn").checked = false; $("phoneState").textContent = err.message; } });
on("copyCode", "click", (e) => copy(phone.code, e.target)); on("copyLink", "click", (e) => copy(`${phone.url}/#${phone.code}`, e.target));
on("newCode", "click", async () => { showPhone(await call("resetPhone")); toast("Old codes no longer work."); });
function showUpdate(u) { $("updNow").hidden = u.status !== "ready"; $("updNow").title = `Version ${u.version} is ready. Unchained closes for a minute or two, then reopens.`; $("updState").textContent = `Version ${u.current ?? S.version}. ` + ({ unconfigured: "Updates are not set up yet.", portable: "The portable version does not update itself.", latest: "You have the newest version.", downloading: `Downloading ${u.version ?? ""} ${u.percent ? u.percent + "%" : ""}`, ready: `Version ${u.version} is ready.`, error: "Could not check: " + u.error }[u.status] ?? ""); $("updBtn").textContent = u.status === "ready" ? "Restart and update" : "Check for updates"; $("updBtn").disabled = ["unconfigured", "portable", "downloading"].includes(u.status); if (u.status === "ready" && !$("settings").open) toast(`Version ${u.version} is ready. It installs when you close the app.`); }
on("updNow", "click", async () => { toast("Updating. Unchained will reopen in a minute or two."); setTimeout(() => call("installUpdate").catch(() => {}), 1500); });
on("updBtn", "click", async () => { if ($("updBtn").textContent.startsWith("Restart")) return call("installUpdate"); $("updState").textContent = "Checking…"; showUpdate(await call("checkUpdate")); });

// ---------- Live events ----------
let drawQueued = false;
function ringFor(t) { return !busyChat ? "idle" : /^Waiting/.test(t) ? "wait" : /^(Writ|Sav|Edit|Run)/.test(t) ? "write" : "think"; }
function status(t) { statusText = t; ringState(ringFor(t)); const t0 = Date.now(); clearInterval(tick); const f = () => { const s = Math.round((Date.now() - t0) / 1000), line = t + (s > 2 ? ` · ${s}s` : ""); if (live) live.busy.textContent = line; if (busyChat === chat?.id) $("status").textContent = line; }; f(); tick = setInterval(f, 1000); }
window.api.on(async ({ type, chatId, data, ...rest }) => {
  if (type === "toast") return toast(data);
  if (type === "update") return showUpdate(data);
  if (type === "chats") { if (data) toast(data === 1 ? "A chat from your phone was added." : `${data} chats from your phone were added.`); await refreshChats(); if (chat && busyChat !== chat.id) await reload().catch(() => {}); return; }
  if (type === "focus") return $("input").focus();
  if (type === "pull") { const p = rest.total ? Math.round(100 * (rest.completed ?? 0) / rest.total) : 0; $("pullBar").value = p; $("pullText").textContent = rest.total ? `${p}% of ${(rest.total / 1e9).toFixed(1)} GB` : rest.status; return; }
  if (type === "run_start") { busyChat = chatId; updateSend(); status("Loading the model"); if (chat?.id === chatId) await reload().catch(() => {}); return; }
  if (type === "run_end") { busyChat = null; clearInterval(tick); statusText = ""; ringState("idle"); updateSend(); refreshChats().catch(() => {}); if (chat?.id === chatId) await reload().catch(() => {}); return; }
  if (type === "model_start") return status(data.step ? "Deciding the next step" : "Reading your message");
  if (type === "quiet") return status(chat?.mode === "build" ? "Writing files, this can take several minutes" : "Working");
  if (type === "tool_start") status(((LABEL[data.name] ?? [0, data.name])[1] + " " + subject(data.args)).trim());
  if (chat?.id !== chatId) return;
  if (type === "notice") toast(data);
  if (type === "thinking" && live) { live.thinkBox.hidden = false; live.think.textContent += data; if (!/^Thinking/.test(statusText)) status("Thinking"); live.think.scrollTop = live.think.scrollHeight; }
  if (type === "delta" && live) { live.text += data; if (!/^Writing/.test(statusText)) status("Writing"); if (!drawQueued) { drawQueued = true; setTimeout(() => { drawQueued = false; if (!live) return; const log = $("log"), stick = log.scrollHeight - log.scrollTop - log.clientHeight < 90; live.body.replaceChildren(md(live.text)); if (stick) log.scrollTop = log.scrollHeight; }, 90); } }
  if (type === "message") { if (!chat.messages.some((m) => m.id === data.id)) chat.messages.push(data); render(); }
  if (type === "approval") { chat.approvals = [...(chat.approvals ?? []), data]; render(); status("Waiting for your OK"); }
  if (type === "files") { const had = pages().length; await refreshFiles(true).catch(() => {}); if (!had && pages().length) { setTab("preview"); showPane(true); } }
});

(async () => {
  const i = await call("init"); S = { ...i.settings, projects: i.projects, memory: i.memory }; busyChat = i.running;
  showModel(); showMode(); setTab("preview"); renderProjects(); blank(); await refreshModels();
})().catch((e) => toast(e.message));
