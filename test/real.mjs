// Drives the app with the real local model. Usage: node test/real.mjs <prompt> <name> [mode]
import { _electron } from "playwright-core";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs"; import { join, resolve } from "node:path";
const [prompt, name, mode = "build"] = process.argv.slice(2);
const data = join(process.env.OUT, name); mkdirSync(data, { recursive: true });
if (!existsSync(join(data, "settings.json"))) writeFileSync(join(data, "settings.json"), JSON.stringify({ projectsDir: join(data, "work"), theme: "light", ...JSON.parse(process.env.SET || "{}") }));
const env = { ...process.env, UNCHAINED_DATA: data }; delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch(process.env.EXE ? { executablePath: resolve(process.env.EXE), env, colorScheme: null } : { args: ["."], env, colorScheme: null });
const w = await app.firstWindow(); await w.waitForSelector(".start"); const t0 = Date.now();
await w.click(`#modes [data-mode=${mode}]`); await w.fill("#input", prompt); await w.press("#input", "Enter"); await w.waitForTimeout(1500);
const limit = +(process.env.LIMIT || 900) * 1000; let last = "";
while (Date.now() - t0 < limit) {
  if (await w.evaluate(() => document.getElementById("send").textContent === "Send" && !document.querySelector(".busy"))) break;
  const s = (await w.innerText("#status")).replace(/ · \d+s$/, ""); if (s !== last) { console.log(`${((Date.now() - t0) / 1000).toFixed(0)}s ${s}`); last = s; }
  const run = await w.$(".approve"); if (run) { console.log("COMMAND ASKED: " + (await w.innerText(".approve pre"))); await w.click("text=Don't run"); }
  await w.waitForTimeout(1000);
}
console.log(`finished after ${((Date.now() - t0) / 1000).toFixed(0)}s`); await w.waitForTimeout(800);
await w.screenshot({ path: join(data, "shot.png") }); console.log((await w.innerText("#log")).slice(-1800)); await app.close(); process.exit(0);
