// A used link renews, and links are listed at once. For each pair the link's session there is aged by
// hand, the link is used, and both ends' expiry is read back; then links that answer nothing are added
// and the list is timed.
//   node runs/peer-renew.ts ts-src:ts-src ts-src:blood blood:blood
import * as fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as path from "node:path";

import { session } from "../lib/client.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { http } from "../lib/rpc.ts";
import { removeRoot, type Server, start, target } from "../lib/server.ts";

const DAY = 86_400_000;
const settings = { enableProviderUpdateChecks: false, linkedEnvironmentsEnabled: true };
let failed = 0;
const check = (label: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : `: ${JSON.stringify(detail).slice(0, 600)}`}`);
};

const sql = <T>(server: Server, run: (db: DatabaseSync) => T): T => {
  const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return run(db);
  } finally {
    db.close();
  }
};

const api = await startFakeApi();
for (const pair of process.argv.slice(2)) {
  const [a, b] = pair.split(":") as [string, string];
  console.log(`\n== ${a} links to ${b}`);
  const here = await start(target(a), api.port, { settings });
  const there = await start(target(b), api.port, { settings });
  try {
    const h = await session(here);
    const t = await session(there);
    const code = (await http(there.origin, "POST", "/api/auth/pairing-token", { token: t.token, json: { access: "full-access", purpose: "peer-link" } })).body.credential;
    await h.rpc.call("peerLinks.link", { url: there.origin, pairingCode: code, access: "full-access" });
    const linkSessions = () => sql(there, (db) => db.prepare("SELECT session_id, expires_at FROM auth_sessions WHERE subject = 'mcp-client' AND revoked_at IS NULL").all() as any[]);
    const stored = () => sql(here, (db) => db.prepare("SELECT expires_at FROM peer_environment_links").get() as any).expires_at as string;
    const age = (ms: number) => sql(there, (db) => db.prepare("UPDATE auth_sessions SET expires_at = ? WHERE subject = 'mcp-client' AND revoked_at IS NULL").run(new Date(Date.now() + ms).toISOString()));
    const token = () => {
      const name = sql(here, (db) => db.prepare("SELECT secret_name FROM peer_environment_links").get() as any).secret_name as string;
      return fs.readFileSync(path.join(here.baseDir, "userdata/secrets", `${name}.bin`), "utf8");
    };
    const use = () =>
      http(there.origin, "POST", "/mcp", {
        token: token(),
        json: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } },
        headers: { accept: "application/json, text/event-stream" },
      });
    const near = (iso: string | undefined, ms: number) => iso !== undefined && Math.abs(Date.parse(iso) - Date.now() - ms) < 60_000;

    check("one link session, thirty days out", linkSessions().length === 1 && near(linkSessions()[0].expires_at, 30 * DAY), linkSessions());
    age(29.5 * DAY);
    const fresh = await use();
    check("a use less than a day short renews nothing", fresh.status === 200 && near(linkSessions()[0].expires_at, 29.5 * DAY), [fresh.status, linkSessions()]);
    check("and says when it ends", near(fresh.headers["t3-link-expires-at"] as string, 29.5 * DAY), fresh.headers);
    age(2 * DAY);
    const used = await use();
    check("a use renews it to thirty days", used.status === 200 && near(linkSessions()[0].expires_at, 30 * DAY), [used.status, linkSessions()]);
    check("and says so", near(used.headers["t3-link-expires-at"] as string, 30 * DAY), used.headers);
    // The linking side records what it hears: an item read goes over the link.
    age(3 * DAY);
    await h.rpc.call("peerLinks.threadItem", { environmentId: (await http(there.origin, "GET", "/.well-known/t3/environment")).body.environmentId, threadId: "none", itemId: "none" }).catch(() => undefined);
    check("the linking side records the new end", near(stored(), 30 * DAY) && near(linkSessions()[0].expires_at, 30 * DAY), [stored(), linkSessions()]);
    age(-1000);
    const late = await use();
    check("an ended session is not renewed", late.status === 401 && Date.parse(linkSessions()[0].expires_at) < Date.now(), [late.status, linkSessions()]);
    age(30 * DAY);

    // Three more links whose addresses answer nothing: each takes its whole probe to be found down.
    sql(here, (db) => {
      const row = db.prepare("SELECT * FROM peer_environment_links").get() as Record<string, any>;
      for (let i = 1; i <= 3; i++) {
        const copy = { ...row, environment_id: `down-${i}`, label: `down ${i}`, urls_json: JSON.stringify([`http://100.64.99.${i}:9`]) };
        const keys = Object.keys(copy);
        db.prepare(`INSERT INTO peer_environment_links (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => (copy as any)[k]));
      }
    });
    const from = Date.now();
    const listed: any = await h.rpc.call("peerLinks.list", {});
    const took = Date.now() - from;
    const statuses = listed.links.map((l: any) => l.status).sort();
    check(`four links, three down, listed in ${took} ms`, took < 6000 && statuses.join() === "reachable,unreachable,unreachable,unreachable", [took, statuses]);
    h.rpc.close();
    t.rpc.close();
  } catch (error: any) {
    check(`${pair} ran to the end`, false, String(error?.stack ?? error));
  } finally {
    for (const server of [here, there]) {
      await server.stop();
      removeRoot(server);
    }
  }
}
api.stop();
console.log(failed ? `${failed} checks failed` : "all checks passed");
process.exit(failed ? 1 : 0);
