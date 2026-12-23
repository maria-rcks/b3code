// node orphan.mjs <t3-blood> <port>: the desktop app dies without stopping its server; the server must end by
// itself and free the home. A small process stands in for the app and hands over the bootstrap envelope.
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
const [binary, port] = process.argv.slice(2);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-orphan-")), home = path.join(root, "t3");
const envelope = JSON.stringify({ mode: "desktop", noBrowser: true, port: Number(port), t3Home: home, host: "127.0.0.1", desktopBootstrapToken: "x".repeat(48), tailscaleServeEnabled: false, tailscaleServePort: 443 });
const app = `const c = require("child_process").spawn(${JSON.stringify(binary)}, ["--bootstrap-fd", "3"], { stdio: ["ignore", "ignore", "ignore", "pipe"], detached: true });
c.stdio[3].end(${JSON.stringify(envelope + "\n")}); console.log(c.pid); setInterval(() => {}, 1000);`;
const parent = spawn(process.execPath, ["-e", app], { env: { ...process.env, HOME: root }, stdio: ["ignore", "pipe", "inherit"] });
const pid = Number(await new Promise((r) => parent.stdout.once("data", (d) => r(String(d).trim()))));
const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
const answers = async () => { try { return (await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`)).ok; } catch { return false; } };
for (let i = 0; i < 100 && !(await answers()); i++) await new Promise((r) => setTimeout(r, 100));
const up = await answers();
await new Promise((r) => setTimeout(r, 3000));
const stays = alive();
parent.kill("SIGKILL");
const at = Date.now();
while (alive() && Date.now() - at < 15_000) await new Promise((r) => setTimeout(r, 50));
console.log(`answered: ${up} | runs while the app does: ${stays} | ended by itself: ${!alive()} after ${Date.now() - at} ms`);
if (alive()) process.kill(pid, "SIGKILL");
fs.rmSync(root, { recursive: true, force: true });
process.exit(up && stays && Date.now() - at < 15_000 ? 0 : 1);
