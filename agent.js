// The build loop: model -> tools -> automatic check -> fixes.
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const { toolsFor, runTool, cut } = require("./tools");

const PROMPTS = {
  chat: "You are a helpful, direct assistant running privately on the user's Windows computer. Answer clearly and concisely in Markdown.",
  plan: "You are a careful software planner. Look at the project files if there are any, then write a short plan: what will be built, the files, the features, and how each will be tested. Do not write the code yet.",
  build: `You are a skilled builder working in a real project folder on the user's Windows computer. You make things; you do not describe them.
Rules:
- When asked to make or change something, use write_file and edit_file. Never paste code in your reply.
- Make complete, working, good-looking results. No placeholders, no "TODO", no missing features.
- For apps, games, tools and pages, prefer one self-contained index.html with inline CSS and JavaScript, unless the user wants something else. Do not depend on internet files.
- After building a page, use check_page with a script that clicks the main controls and returns what changed. Fix every problem you find.
- For other programs, run them with run_command to prove they work.
- Finish with one or two short sentences: what you made and how to use it. Only claim what you tested.
- If the user only asks a question, just answer it.`,
};

const est = (m) => ((m.content?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0)) / 3.3 + (m.images?.length ?? 0) * 800 + 8;

/** Convert stored messages to API messages that fit the context window. */
function fit(messages, budget) {
  const out = messages.filter((m) => !m.error).map((m) => {
    const r = { role: m.role, content: m.content ?? "" };
    if (m.images?.length) r.images = m.images;
    if (m.tool_calls) r.tool_calls = m.tool_calls;
    if (m.tool_name) r.tool_name = m.tool_name;
    return r;
  });
  let total = out.reduce((n, m) => n + est(m), 0);
  // First shorten old bulky tool traffic, then drop the oldest messages.
  for (let i = 0; i < out.length - 6 && total > budget; i++) {
    const before = est(out[i]);
    if (out[i].role === "tool" && out[i].content.length > 300) out[i].content = out[i].content.slice(0, 200) + "\n… (shortened; use the tool again if needed)";
    if (out[i].tool_calls) out[i].tool_calls = out[i].tool_calls.map((t) => {
      const args = { ...t.function.arguments };
      for (const k of Object.keys(args)) if (typeof args[k] === "string" && args[k].length > 300) args[k] = "(shortened; read the file for its content)";
      return { ...t, function: { ...t.function, arguments: args } };
    });
    delete out[i].images;
    total += est(out[i]) - before;
  }
  while (out.length > 2 && total > budget) {
    total -= est(out.shift());
    while (out.length > 2 && out[0].role !== "user") total -= est(out.shift());
    if (out.length <= 2) break;
  }
  return out;
}

const EXT = { html: "index.html", css: "style.css", javascript: "script.js", js: "script.js", python: "main.py", py: "main.py", typescript: "main.ts", ts: "main.ts", json: "data.json", powershell: "script.ps1", ps1: "script.ps1" };
/** If the model pasted code instead of saving it, turn the blocks into files. */
function pastedFiles(content) {
  const files = [];
  const rest = content.replace(/(?:^|\n)([^\n]*)\n+```([\w+-]*)[^\n]*\n([\s\S]*?)(?:\n```|$)/g, (all, before, lang, code) => {
    const def = EXT[lang.toLowerCase()];
    if (!def || code.split("\n").length < 12) return all;
    const named = before.match(/([\w-]+(?:\/[\w-]+)*\.(?:html|css|js|py|ts|json|ps1))\b/i);
    let name = named ? named[1] : def;
    if (files.some((f) => f.path === name)) return all;
    files.push({ path: name, content: code + "\n" });
    return `\n${before}\n\n*Saved as \`${name}\`.*`;
  });
  return { files, rest: rest.trim() };
}

/** Uses node:http because fetch gives up after five silent minutes, and a long file is written silently. */
function post(url, body, signal) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: "POST", headers: { "Content-Type": "application/json" }, signal }, resolve);
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}
async function* streamChat(base, body, signal, onQuiet) {
  const r = await post(base + "/api/chat", body, signal);
  r.setEncoding("utf8");
  if (r.statusCode !== 200) { let t = ""; for await (const c of r) t += c; let e = t; try { e = JSON.parse(t).error; } catch {} throw new Error(e || `The model service answered ${r.statusCode}.`); }
  let buf = "", finished = false, quiet;
  try {
    for await (const chunk of r) {
      clearTimeout(quiet); quiet = setTimeout(onQuiet, 4000);
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        const j = JSON.parse(line);
        if (j.error) throw new Error(j.error);
        if (j.done) finished = true;
        yield j;
      }
    }
  } finally { clearTimeout(quiet); }
  if (!finished) throw new Error("terminated");
}

/**
 * host: { base, store, emit(type, data), root(create), approve(cmd), checkPage(path, script), signal }
 */
async function runAgent(chat, host) {
  const { store, emit, signal } = host;
  const cfg = store.settings;
  const turn = randomUUID();
  const checkpoint = {};
  const changed = new Set();
  let checkedVersion = 0, version = 0, fixes = 0, nudged = 0, wroteAny = false, boost = true;
  const project = store.projects.find((p) => p.id === chat.projectId);

  const system = [PROMPTS[chat.mode] ?? PROMPTS.chat, `Today is ${new Date().toDateString()}.`,
    cfg.instructions && `The user's standing instructions:\n${cfg.instructions}`,
    project?.instructions && `Instructions for the project "${project.name}":\n${project.instructions}`,
    cfg.useMemory && store.memory.length && `Things you remember about the user:\n- ${store.memory.slice(-30).join("\n- ")}`,
  ].filter(Boolean).join("\n\n");
  const tools = toolsFor(chat.mode, cfg);

  const ctx = {
    signal, root: () => host.root(chat.mode === "build"), approve: host.approve,
    touch(file) {
      if (!(file in checkpoint)) checkpoint[file] = fs.existsSync(file) ? fs.readFileSync(file).toString("base64") : null;
      changed.add(path.relative(fs.realpathSync(host.root(true)), file).replaceAll("\\", "/"));
      version++; wroteAny = true;
    },
    async checkPage(p, script) { const r = await host.checkPage(p, script); if (!r.problems.length) checkedVersion = version; return r.report; },
    remember(fact) { if (!fact.trim()) throw new Error("Nothing to remember."); if (!store.memory.includes(fact)) store.setMemory([...store.memory, fact]); return "Remembered."; },
  };
  const push = (m) => { const msg = { id: randomUUID(), ts: Date.now(), ...m }; chat.messages.push(msg); chat.updated = Date.now(); store.saveChat(chat); emit("message", msg); return msg; };
  const execTool = async (name, args) => {
    emit("tool_start", { name, args });
    try { return { ok: true, content: String(await runTool(name, args, ctx)) }; }
    catch (e) { return { ok: false, content: "Error: " + (e.code === "ENOENT" ? "File not found." : e.message) }; }
  };

  try {
    for (let step = 0; step < 40; step++) {
      signal.throwIfAborted();
      const reserve = Math.min(8192, Math.floor(cfg.numCtx / 2));
      const budget = cfg.numCtx - reserve - (system.length + JSON.stringify(tools).length) / 3.3;
      const body = { model: cfg.model, stream: true, keep_alive: "15m", messages: [{ role: "system", content: system }, ...fit(chat.messages, budget)], options: { num_ctx: cfg.numCtx, temperature: cfg.temperature, num_predict: reserve } };
      if (boost && cfg.boost && /9b/i.test(cfg.model)) body.options.num_gpu = 24; // fits a 6 GB card; far faster than the automatic split
      if (tools.length && host.caps.has("tools")) body.tools = tools;
      if (host.caps.has("thinking")) body.think = !!cfg.thinking;
      emit("model_start", { step });
      let content = "", thinking = "", calls = [], last = {};
      try {
        for await (const j of streamChat(host.base, body, signal, () => emit("quiet"))) {
          const m = j.message ?? {};
          if (m.thinking) { thinking += m.thinking; emit("thinking", m.thinking); }
          if (m.content) { content += m.content; emit("delta", m.content); }
          if (m.tool_calls) calls.push(...m.tool_calls);
          if (j.done) last = j;
        }
      } catch (e) {
        if (signal.aborted && (content || thinking)) push({ role: "assistant", content, thinking, stopped: true });
        if (!signal.aborted && boost && body.options.num_gpu && !content && !thinking && /memory|allocat|load|llama|terminated|ECONN|500/i.test(e.message)) { boost = false; step--; continue; }
        // A malformed tool call is reported as a server error; let the model retry.
        if (!signal.aborted && /tool call|parse|XML|JSON/i.test(e.message) && nudged++ < 3) {
          push({ role: "user", auto: true, content: "[Automatic] Your last tool call was malformed. Try again with valid arguments. Use smaller files or edit_file if it was very long." });
          continue;
        }
        throw e;
      }
      const stats = { tokens: last.eval_count ?? 0, speed: last.eval_duration ? last.eval_count / (last.eval_duration / 1e9) : 0, context: (last.prompt_eval_count ?? 0) + (last.eval_count ?? 0) };

      if (calls.length) {
        push({ role: "assistant", content, thinking, tool_calls: calls, stats });
        for (const c of calls) {
          signal.throwIfAborted();
          const { name, arguments: args } = c.function;
          const r = await execTool(name, args);
          push({ role: "tool", tool_name: name, content: r.content, ok: r.ok });
          emit("files", {});
        }
        continue;
      }

      // No tool calls: save any pasted code as real files.
      let saved = [];
      if (chat.mode === "build") {
        const p = pastedFiles(content);
        for (const f of p.files) { const r = await execTool("write_file", f); if (r.ok) saved.push(f.path); }
        if (saved.length === p.files.length && saved.length) content = p.rest;
      }
      if (!content.trim() && nudged < 3) {
        nudged++;
        push({ role: "user", auto: true, content: last.done_reason === "length" ? "[Automatic] You ran out of space. Continue with shorter thinking; build in smaller steps." : "[Automatic] Your reply was empty. Continue the task, or give a short final answer." });
        continue;
      }
      const msg = push({ role: "assistant", content, thinking, stats, ...(saved.length && { saved }) });
      if (saved.length) emit("files", {});

      // Automatic check of the page, with errors sent back for repair.
      if (chat.mode === "build" && wroteAny && version !== checkedVersion) {
        const root = host.root(true);
        const page = [...changed].filter((f) => /\.html?$/i.test(f) && fs.existsSync(path.join(root, f))).at(-1) ?? (fs.existsSync(path.join(root, "index.html")) && [...changed].some((f) => /\.(js|css)$/i.test(f)) ? "index.html" : null);
        if (page) {
          emit("tool_start", { name: "check_page", args: { path: page } });
          const r = await host.checkPage(page);
          checkedVersion = version;
          if (r.problems.length && cfg.autoFix && fixes < 3) {
            fixes++;
            push({ role: "user", auto: true, content: `[Automatic check of ${page}] Problems found:\n${cut(r.problems.join("\n"), 2500)}\nFix them in the files now.` });
            continue;
          }
          msg.check = { page, problems: r.problems };
          store.saveChat(chat);
        }
      }
      return;
    }
    push({ role: "assistant", content: "I stopped after 40 steps. Send **continue** to keep going." });
  } finally {
    if (Object.keys(checkpoint).length) {
      store.write(path.join("checkpoints", turn + ".json"), checkpoint);
      const lastMsg = chat.messages.findLast((m) => m.role === "assistant");
      if (lastMsg) { lastMsg.checkpoint = turn; lastMsg.changed = [...changed]; store.saveChat(chat); }
    }
  }
}
module.exports = { runAgent, fit, pastedFiles };
