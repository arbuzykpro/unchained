// Puts finished pages through the app's own check. Usage: node test/pages.mjs <file.html> ...
import { _electron } from "playwright-core"; import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { server, seen } from "./mock.mjs";
await new Promise((r) => server.listen(0, "127.0.0.1", r)); const data = mkdtempSync(join(tmpdir(), "unchp-"));
writeFileSync(join(data, "settings.json"), JSON.stringify({ model: "mock:9b", projectsDir: join(data, "work") }));
const env = { ...process.env, UNCHAINED_DATA: data, UNCHAINED_OLLAMA: `http://127.0.0.1:${server.address().port}` }; delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ args: ["."], env }), w = await app.firstWindow(); w.setDefaultTimeout(30000); await w.waitForSelector(".start");
for (const f of process.argv.slice(2)) {
  await w.click("#new"); await w.click("#modes [data-mode=build]"); const n = seen.length; await w.fill("#input", "file " + f); await w.press("#input", "Enter"); await w.waitForTimeout(500);
  await w.waitForFunction(() => document.getElementById("send").textContent === "Send" && !document.querySelector(".busy"));
  const c = seen.slice(n).flatMap((q) => q.messages).find((m) => /^\[Automatic check/.test(m.content)); console.log(f.split(/[\\/]real[\\/]/).at(-1).split(/[\\/]/)[0], "=>", c ? c.content.replace("\nFix them in the files now.", "") : (await w.innerText("#log")).match(/index\.html .*/)?.[0]);
}
await app.close(); process.exit(0);
