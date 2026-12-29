// A scripted stand-in for Ollama, to force specific situations.
import http from "node:http"; import { readFileSync } from "node:fs";
export const seen = [];
const tc = (name, args) => ({ message: { role: "assistant", content: "", tool_calls: [{ function: { name, arguments: args } }] } });
const say = (t) => ({ message: { role: "assistant", content: t } });
const page = (js, h = "Counter") => `<!DOCTYPE html><html><head><title>${h}</title></head><body><h1>${h}</h1><button id="b">Add</button><p id="n">0</p><script>${js}</script></body></html>`;
const good = "let n=0;document.getElementById('b').onclick=()=>{document.getElementById('n').textContent=++n}";
let failedOnce = false;
function reply(q) {
  const ms = q.messages, last = ms.at(-1), u = [...ms].reverse().find((m) => m.role === "user" && !m.content.startsWith("[Automatic")).content;
  const since = ms.slice(ms.findLastIndex((m) => m.role === "user" && m.content === u) + 1), tools = since.filter((m) => m.role === "tool").length;
  if (/buggy/.test(u)) {
    if (!since.length) return tc("write_file", { path: "index.html", content: page("undefinedThing.go()") });
    if (/^\[Automatic check/.test(last.content)) return tc("write_file", { path: "index.html", content: page(good) });
    if (tools === 2) return tc("check_page", { path: "index.html", script: "document.getElementById('b').click();document.getElementById('b').click();return document.getElementById('n').textContent" });
    return say("Built the counter.");
  }
  const given = u.match(/^file (.+)$/);
  if (given) return !since.length ? tc("write_file", { path: "index.html", content: readFileSync(given[1], "utf8") }) : /^\[Automatic check/.test(last.content) ? tc("write_file", { path: "index.html", content: page(good) }) : say("Built it.");
  if (/click bug/.test(u)) { const bad = "document.getElementById('b').onclick=()=>{document.querySelectorAll('p').filter(x=>x)}";
    return !since.length ? tc("write_file", { path: "index.html", content: page(bad) }) : /^\[Automatic check/.test(last.content) ? tc("write_file", { path: "index.html", content: page(good) }) : say("Built it."); }
  if (/popup/.test(u)) { const bad = "document.getElementById('b').onclick=()=>{const t = prompt('Task?');document.getElementById('n').textContent=t}";
    if (!since.length) return tc("write_file", { path: "index.html", content: page(bad) });
    if (/^\[Automatic check/.test(last.content)) return tc("write_file", { path: "index.html", content: page(good + ";/* the prompt (old) */const ai={prompt(){}};ai.prompt()") });
    return say("Built it."); }
  if (/paste/.test(u)) return say("Here you go:\n\n**notes.html**\n```html\n" + page(good, "Pasted").replace(/></g, ">\n<") + "\n\n\n\n\n\n```\nEnjoy.");
  if (/command/.test(u)) return tools ? say("Result: " + last.content) : tc("run_command", { command: "Write-Output ('he'+'llo')" });
  if (/escape/.test(u)) return tools ? say("Result: " + last.content) : tc("write_file", { path: "../evil.txt", content: "x" });
  if (/bluff/.test(u)) return tools ? say(/honesty check/.test(last.content) ? "I have not tested this." : "Tested and working!") : tc("write_file", { path: "fps.lua", content: "print(1)" });
  if (/where am i/.test(u)) return tools ? say("Result: " + last.content) : tc("run_command", { command: "Write-Output (-join [char[]](1044,1086,1082)); cmd /c echo %CD%" });
  if (/slow/.test(u)) return "slow";
  if (/malformed/.test(u)) { if (!failedOnce) { failedOnce = true; return { error: "error parsing tool call: invalid JSON" }; } return say("Recovered."); }
  if (/remember/.test(u)) return tools ? say("Noted.") : tc("remember", { fact: "Likes green" });
  if (/markdown/.test(u)) return say("# Title\n\n<img src=x onerror=\"window.pwned=1\"><script>window.pwned=1</script>\n\n```js\nconst a = 1;\n```\n\n[link](https://example.com)");
  if (/Build this plan/.test(u)) return tools ? say("Done.") : tc("write_file", { path: "index.html", content: page(good, "Planned") });
  if (/plan/.test(u)) return say("1. Make a page");
  if (/edit it/.test(u)) return tools ? say("Edited.") : tc("edit_file", { path: "index.html", old_text: "<h1>Counter</h1>", new_text: "<h1>Better</h1>" });
  return say("Echo: " + u.slice(0, 200) + (last.images ? ` [${last.images.length} image]` : ""));
}
export const server = http.createServer({ requestTimeout: 0 }, async (q, s) => {
  let b = ""; for await (const c of q) b += c; const j = b ? JSON.parse(b) : {};
  if (q.url === "/api/tags") return s.end(JSON.stringify({ models: [{ name: "mock:9b", size: 6.4e9 }, { name: "other:4b", size: 3e9 }] }));
  if (q.url === "/api/show") return s.end(JSON.stringify({ capabilities: ["completion", "tools", "thinking", "vision"] }));
  if (q.url === "/api/delete") { seen.push({ deleted: j.model }); return s.end("{}"); }
  if (q.url === "/api/pull") { for (const c of [10, 60, 100]) { s.write(JSON.stringify({ status: "pulling", total: 1e9, completed: c * 1e7 }) + "\n"); await new Promise((r) => setTimeout(r, 250)); } return s.end('{"status":"success"}\n'); }
  if (q.url === "/api/chat") {
    seen.push(j); const r = reply(j);
    if (r === "slow") { for (let i = 0; i < 200 && !s.destroyed; i++) { s.write(JSON.stringify(say("word ")) + "\n"); await new Promise((r) => setTimeout(r, 100)); } return s.end(); }
    if (r.error) { s.statusCode = 500; return s.end(JSON.stringify(r)); }
    if (j.think) s.write(JSON.stringify({ message: { role: "assistant", thinking: "Considering it." } }) + "\n");
    if (/silent/.test(j.messages.at(-1).content)) await new Promise((r) => setTimeout(r, +(process.env.SILENCE || 6000)));
    s.write(JSON.stringify(r) + "\n");
    return s.end(JSON.stringify({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop", eval_count: 50, eval_duration: 1e9, prompt_eval_count: 500 }) + "\n");
  }
  s.statusCode = 404; s.end("{}");
});
