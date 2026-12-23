// Which addresses each server listens on, whom `--lan` turns away, and which client address a session records.
// Needs a public address on the loopback device: sudo ip addr add 203.0.113.5/32 dev lo
//   node wire/addresses.ts [--servers ts-bundle,blood]
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import { sleep } from "../lib/clock.ts";
import { freePort, target } from "../lib/server.ts";

const { values: args } = parseArgs({ options: { servers: { type: "string", default: "ts-bundle,blood" } } });
const lan = Object.values(os.networkInterfaces()).flat().find((a) => a!.family === "IPv4" && /^(10|172|192)\./.test(a!.address))?.address;
const post = (host: string, port: number, code: string, headers: Record<string, string>) =>
  new Promise<string>((resolve) => {
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: code,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
    }).toString();
    const request = http.request(
      { host, port, method: "POST", path: "/oauth/token", timeout: 3000, localAddress: host === "203.0.113.5" ? host : undefined, headers: { "content-type": "application/x-www-form-urlencoded", "x-t3-orchestration-protocol": "2", "user-agent": "check", ...headers } },
      (r) => {
        r.resume();
        r.on("end", () => resolve(String(r.statusCode)));
      },
    );
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", (e: any) => resolve(e.code ?? e.message));
    request.end(body);
  });

const cases: Array<[string[], string, Record<string, string>]> = [
  [["--host", "127.0.0.1"], "127.0.0.1", {}],
  [["--host", "127.0.0.1"], "::1", {}],
  [["--host", "127.0.0.1"], "127.0.0.1", { "x-forwarded-for": "9.9.9.9, 100.64.1.2" }],
  [["--host", "127.0.0.1"], "127.0.0.1", { "x-forwarded-for": "fd7a::5" }],
  [["--host", "127.0.0.1"], "127.0.0.1", { "x-forwarded-for": "nonsense" }],
  [["--host", "::1"], "::1", {}],
  [["--host", "::1"], "127.0.0.1", {}],
  [["--host", "::"], "127.0.0.1", {}],
  [["--host", "::"], "::1", {}],
  [["--host", "0.0.0.0"], "203.0.113.5", { "x-forwarded-for": "10.0.0.9" }],
  [["--lan"], "127.0.0.1", {}],
  ...(lan ? [[["--lan"], lan, { "x-forwarded-for": "8.8.8.8" }] as [string[], string, Record<string, string>]] : []),
  [["--lan"], "203.0.113.5", {}],
];
const seen: Record<string, string[]> = {};
await Promise.all(
  args.servers.split(",").map(async (name) => {
    const t = target(name);
    seen[name] = [];
    for (const [flags, host, headers] of cases) {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));
      const port = await freePort();
      const child = spawn(t.argv[0]!, [...t.argv.slice(1), "serve", "--base-dir", path.join(root, "base"), "--port", String(port), ...flags, root], {
        cwd: t.cwd,
        env: { PATH: process.env.PATH, HOME: root, T3CODE_TELEMETRY_ENABLED: "false", OTEL_SDK_DISABLED: "true" },
      });
      let out = "";
      for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out += d));
      const until = Date.now() + 60_000;
      while (!/Token: \S+/.test(out) && child.exitCode === null && Date.now() < until) await sleep(50);
      const code = /Token: (\S+)/.exec(out)?.[1] ?? "";
      const origin = /Connection string: (\S+)/.exec(out)?.[1]?.replace(`:${port}`, ":PORT").replace(lan ?? "-", "LAN");
      const status = await post(host, port, code, headers);
      let recorded: unknown;
      try {
        const db = new DatabaseSync(path.join(root, "base/userdata/statev2.sqlite"), { readOnly: true });
        recorded = db.prepare("SELECT client_ip_address AS ip FROM auth_sessions WHERE client_user_agent = 'check'").all().map((r: any) => r.ip).join();
        db.close();
      } catch (e) {
        recorded = (e as Error).message;
      }
      if (!code) console.log(`${name} ${flags.join(" ")}: no code\n${out.slice(-600)}`);
      seen[name]!.push(`${status} ip=${String(recorded).replace(lan ?? "-", "LAN")} origin=${origin}${out.includes("outside the private network") ? " logged" : ""}`);
      const gone = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await Promise.race([gone, sleep(8000)]);
      child.kill("SIGKILL");
      fs.rmSync(root, { recursive: true, force: true });
    }
  }),
);
let differ = 0;
cases.forEach(([flags, host, headers], i) => {
  const row = Object.values(seen).map((s) => s[i]);
  const same = row.every((r) => r === row[0]);
  if (!same) differ++;
  console.log(`${same ? "same  " : "DIFFER"} ${flags.join(" ")} from ${host.replace(lan ?? "-", "LAN")} ${JSON.stringify(headers)}\n     ${same ? row[0] : row.join("\n     ")}`);
});
console.log(`${cases.length} cases, ${differ} differ`);
process.exit(differ ? 1 : 0);
