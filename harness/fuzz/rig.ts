// One server a fuzzer works on: started from a prepared folder, watched for death and for work that never ends.
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { session } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { cpuMs } from "../lib/proc.ts";
import { Rpc } from "../lib/rpc.ts";
import { removeRoot, type Server, start, type StartOptions, target } from "../lib/server.ts";

export const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));

/** A copy of a stopped server's folder, with the paths its database names moved along. */
export const copyRoot = (from: string): string => {
  const to = scratch();
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  const db = new DatabaseSync(path.join(to, "base/userdata/statev2.sqlite"));
  db.exec("BEGIN");
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE '%VIRTUAL%' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts%'").all() as any[])
    for (const c of db.prepare(`PRAGMA table_info("${name}")`).all() as any[])
      try {
        db.prepare(`UPDATE "${name}" SET "${c.name}" = replace("${c.name}", ?, ?) WHERE typeof("${c.name}") = 'text' AND instr("${c.name}", ?) > 0`).run(from, to, from);
      } catch {}
  db.exec("COMMIT");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return to;
};

export interface Death {
  what: "DIED" | "SPINS" | "SILENT";
  why: string;
}

export class Rig {
  server!: Server;
  token = "";
  rpc!: Rpc;
  root = "";
  private make: () => { root?: string; options?: StartOptions };
  constructor(make: () => { root?: string; options?: StartOptions }) {
    this.make = make;
  }
  async open() {
    const { root, options } = this.make();
    // Away from the caller's home: relative paths in a payload make files where the server runs.
    const t = { ...target("blood"), cwd: path.join(scratch(), "a/b/c") };
    fs.mkdirSync(t.cwd, { recursive: true });
    this.server = await start(t, 9, { ...options, ...(root ? { root } : {}) });
    this.root = this.server.root;
    ({ token: this.token, rpc: this.rpc } = await session(this.server));
  }
  alive = () => {
    try {
      process.kill(this.server.pid, 0);
      return !/\bZ\b/.test(fs.readFileSync(`/proc/${this.server.pid}/stat`, "utf8").split(") ")[1]!.slice(0, 1));
    } catch {
      return false;
    }
  };
  trap = () => trapIn(this.server.output());
  /** Whether it still answers, and rests when nobody asks for anything. */
  async check(): Promise<Death | undefined> {
    if (!this.alive()) return { what: "DIED", why: this.trap() };
    const ok = await fetch(`${this.server.origin}/.well-known/t3/environment`, { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);
    if (!ok) return this.alive() ? { what: "SILENT", why: "no answer in 8 s" } : { what: "DIED", why: this.trap() };
    for (let busy = 0; ; busy++) {
      const before = cpuMs(this.server.pid);
      await sleep(150);
      if (!this.alive()) return { what: "DIED", why: this.trap() };
      if (cpuMs(this.server.pid) - before < 120) return undefined;
      if (busy > 130) return { what: "SPINS", why: "a thread worked 20 s with nothing to do" };
    }
  }
  async close() {
    this.rpc?.close();
    const from = Date.now();
    await this.server.stop().catch(() => {});
    if (Date.now() - from > 5000) console.log(`took ${Date.now() - from} ms to stop: ${this.server.output().split("\n").filter((l) => /not ended|loops/.test(l)).slice(-2).join(" ").slice(0, 400)}`);
    removeRoot(this.server);
    fs.rmSync(path.resolve(this.server.target.cwd, "../../.."), { recursive: true, force: true });
  }
}

export const trapIn = (output: string) => {
  const lines = output.split("\n");
  const at = lines.findLastIndex((l) => /blood (trap|crash|failure|blame)/.test(l));
  return at < 0 ? output.slice(-300) : lines.slice(at, at + 9).join("\n").slice(0, 700);
};
