// The skills and commands `server.refreshProviders` finds for a directory, over real folder trees,
// from both servers: Claude, Codex, Cursor and Pi.
//   harness/run.sh <vm> 'T3_BLOOD=<binary> node workspace-scan.ts'
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { session } from "./lib/client.ts";
import { start, target } from "./lib/server.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3-scan-"));
const file = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  fs.writeFileSync(path.join(root, name), text);
};
const skill = (name: string, description: string, extra = "") => `---\nname: ${name}\ndescription: ${description}\n${extra}---\nBody.\n`;

file("claude-home/skills/alpha/SKILL.md", skill("alpha", "User skill"));
file("claude-home/skills/shared/SKILL.md", skill("shared", "User wins"));
file("claude-home/skills/off/SKILL.md", skill("off", "Turned off"));
file("claude-home/skills/manual/SKILL.md", skill("manual", "Only the person", "disable-model-invocation: true\n"));
file("claude-home/skills/broken/SKILL.md", "---\nname: [\n---\n");
file("claude-home/skills/bare/SKILL.md", "No front matter.\n");
file("claude-home/settings.json", JSON.stringify({ skillOverrides: { off: "off" } }));
file("claude-home/commands/note.md", "---\ndescription: A user command\n---\nDo it.\n");
file("project/.claude/skills/shared/SKILL.md", skill("shared", "Project loses"));
file("project/.claude/skills/beta/SKILL.md", skill("beta", "Project skill"));
file("project/.claude/commands/ship.md", "---\ndescription: Ship it\nargument-hint: <what>\n---\nShip $ARGUMENTS\n");
file("codex-home/skills/gamma/SKILL.md", skill("gamma", "Codex user skill"));
file("project/.agents/skills/delta/SKILL.md", skill("delta", "Codex project skill"));
file("project/.codex/skills/epsilon/SKILL.md", skill("epsilon", "Codex folder skill"));
file("project/.pi/skills/zeta/SKILL.md", skill("zeta", "Pi project skill"));
file("project/.pi/prompts/review.md", "---\ndescription: Review it\n---\nReview $1\n");
file("project/.cursor/skills/eta/SKILL.md", skill("eta", "Cursor project skill"));
fs.mkdirSync(path.join(root, "project/.git"), { recursive: true });
file("project/.git/HEAD", "ref: refs/heads/main\n");

const settings = {
  providerInstances: {
    claudeAgent: { driver: "claudeAgent", config: { homePath: path.join(root, "claude-home") } },
    codex: { driver: "codex", config: { homePath: path.join(root, "codex-home") } },
    pi: { driver: "pi", enabled: true },
    cursor: { driver: "cursor", enabled: true },
  },
};

const found: Record<string, Record<string, unknown>> = {};
for (const name of ["ts-src", "blood"]) {
  const server = await start(target(name), 9, { settings, env: { HOME: path.join(root, `home-${name}`) } });
  const { rpc } = await session(server);
  await rpc.call("server.refreshProviders", { omitProviders: true });
  found[name] = {};
  for (const instanceId of ["claudeAgent", "codex", "pi", "cursor"]) {
    const out = await rpc.call("server.refreshProviders", {
      instanceId,
      cwd: path.join(root, "project"),
      fresh: true,
      workspaceSnapshotsOnDemand: true,
    });
    const snapshot = out.providers[0]?.workspaceSnapshots?.[0];
    const clean = (value: unknown) => JSON.parse(JSON.stringify(value ?? null).replaceAll(root, "<root>").replaceAll(`home-${name}`, "home-x"));
    found[name][`${instanceId} skills`] = clean(snapshot?.skills);
    found[name][`${instanceId} commands`] = clean(snapshot?.slashCommands);
    found[name][`${instanceId} pending`] = snapshot?.slashCommandsPending ?? false;
  }
  await server.stop();
}
let different = 0;
for (const key of Object.keys(found["ts-src"]!)) {
  const a = JSON.stringify(found["ts-src"]![key]);
  const b = JSON.stringify(found.blood![key]);
  const count = Array.isArray(found["ts-src"]![key]) ? `${(found["ts-src"]![key] as unknown[]).length} entries` : a;
  console.log("RES", key.padEnd(22), a === b ? `same (${count})` : `DIFF\n  ts    ${a}\n  blood ${b}`);
  if (a !== b) different++;
}
console.log("RES", different === 0 ? "all the same" : `${different} differ`);
fs.rmSync(root, { recursive: true, force: true });
process.exit(different === 0 ? 0 : 1);
