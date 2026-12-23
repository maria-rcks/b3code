// How soon a client hears of a change made outside the server, and how long a stop takes.
//   node bench/react.ts --servers ts-bundle,blood [--rounds 5]
// Changes: settings.json and keybindings.json rewritten (in place, then by rename), `git checkout` in the project,
// how late a scheduled task's first run is, and SIGTERM with a client connected.
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";

import { createProject, modelSelection, reportActivity, session } from "../lib/client.ts";
import { now, sleep } from "../lib/clock.ts";
import { git, removeRoot, start, target } from "../lib/server.ts";
import { median, round } from "../lib/stats.ts";

const { values: args } = parseArgs({ options: { servers: { type: "string", default: "ts-bundle,blood" }, rounds: { type: "string", default: "5" } } });
const names = args.servers.split(",");
const results: Record<string, Record<string, number[]>> = Object.fromEntries(names.map((n) => [n, {}]));
const LIMIT = 8_000;

for (const name of names) {
  const put = (key: string, ms: number) => (results[name]![key] ??= []).push(round(ms, 1));
  const server = await start(target(name), 9);
  const { rpc } = await session(server);
  await reportActivity(rpc, server.project);
  const projectId = await createProject(rpc, server.project);
  const seen: string[] = [];
  let wake = () => {};
  const note = (_: unknown, frame: string) => {
    seen.push(frame);
    wake();
  };
  await rpc.subscribe("subscribeServerConfig", {}, () => true, note);
  await rpc.subscribe("subscribeVcsStatus", { cwd: server.project }, () => true, note);
  const changed = async (key: string, change: () => void, marker: string) => {
    seen.length = 0;
    const from = now();
    change();
    while (!seen.some((f) => f.includes(marker)) && now() - from < LIMIT)
      await Promise.race([new Promise<void>((done) => (wake = done)), sleep(LIMIT - (now() - from))]);
    put(key, seen.some((f) => f.includes(marker)) ? now() - from : Number.NaN);
    await sleep(400);
  };
  const state = path.join(server.baseDir, "userdata");
  const settings = path.join(state, "settings.json");
  const keys = path.join(state, "keybindings.json");
  const replace = (file: string, text: string) => {
    fs.writeFileSync(`${file}.new`, text);
    fs.renameSync(`${file}.new`, file);
  };
  await sleep(4_000);
  for (let i = 0; i < Number(args.rounds); i++) {
    const with_ = (title: string) => JSON.stringify({ ...JSON.parse(fs.readFileSync(settings, "utf8")), addProjectBaseDirectory: title });
    await changed("settingsInPlaceMs", () => fs.writeFileSync(settings, with_(`/tmp/in-place-${i}`)), `in-place-${i}`);
    await changed("settingsRenameMs", () => replace(settings, with_(`/tmp/renamed-${i}`)), `renamed-${i}`);
    await changed("keybindingsMs", () => replace(keys, JSON.stringify([{ key: `ctrl+alt+${i}`, command: "terminal.toggle" }])), "keybindingsUpdated");
    await changed("checkoutMs", () => git(server.project, "checkout", "-qb", `react-${i}`), `react-${i}`);
  }
  // One-time tasks are kept to the minute, so an interval is used: its first run is one interval from now.
  const created = Date.now();
  seen.length = 0;
  await rpc.subscribe("scheduledTasks.subscribe", {}, () => true, note);
  await rpc.call("scheduledTasks.upsert", {
    commandId: randomUUID(), title: "react", prompt: "hello", projectId, modelSelection, runtimeMode: "full-access",
    interactionMode: "default", workspaceStrategy: { type: "root" }, schedule: { type: "interval", everyMs: 60_000 },
    enabled: true, createdBy: "user", creationSource: "web",
  });
  while (Date.now() - created < 75_000) {
    const ran = seen.map((f) => /"lastRunAt":"([^"]+)"/.exec(f)?.[1]).find(Boolean);
    if (ran) {
      put("scheduledLateMs", Date.parse(ran) - created - 60_000);
      break;
    }
    await sleep(50);
  }
  const from = now();
  await server.stop();
  put("stopMs", now() - from);
  removeRoot(server);
}
console.table(Object.fromEntries(Object.keys(results[names[0]!]!).map((key) => [key, Object.fromEntries(names.map((n) => {
  const v = results[n]![key] ?? [];
  return [n, v.length ? `${median(v)} (${Math.min(...v)}..${Math.max(...v)})` : "-"];
}))])));
process.exit(0);
