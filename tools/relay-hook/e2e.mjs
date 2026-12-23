// Webhook deliveries as the T3 Connect relay sends them, against a server holding a test relay key:
// the public URL on the task, a signed proof, a repeat, a late delivery and a forged proof.
// Run it once per server and compare the output.
//   node e2e.mjs <server command...>
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const harness = process.env.T3_HARNESS ?? path.join(os.homedir(), "t3code/scripts/.blood-harness");
const { exchange, Rpc } = await import(`${harness}/lib/rpc.ts`);
const { createProject } = await import(`${harness}/lib/client.ts`);
const [command, ...args] = process.argv.slice(2);
const base = mkdtempSync(path.join(os.tmpdir(), "relay-"));
const project = path.join(base, "project");
for (const dir of ["userdata/secrets", "project"]) mkdirSync(path.join(base, dir), { recursive: true, mode: 0o700 });
const agentScript = path.join(os.homedir(), "t3code/apps/server/scripts/dev-replay-agent.ts");
const devReplay = { driver: "acpRegistry", displayName: "Replay (dev)", config: { source: "local", commandPath: process.execPath, commandArgs: [agentScript] } };
writeFileSync(path.join(base, "userdata/settings.json"), JSON.stringify({ providerInstances: { devReplay } }));
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const secret = (name, value) => writeFileSync(path.join(base, "userdata/secrets", `${name}.bin`), value, { mode: 0o600 });
secret("cloud-mint-ed25519-public-key", publicKey.export({ type: "spki", format: "pem" }));
secret("cloud-relay-url", "https://relay.test/");
secret("cloud-endpoint-runtime-config", JSON.stringify({ providerKind: "cloudflare_tunnel", connectorToken: "unused", tunnelName: "t3-env-0123456789abcdef" }));

const port = 4940 + Math.floor(Math.random() * 20);
const origin = `http://127.0.0.1:${port}`;
let log = "";
const server = spawn(command, [...args, "serve", "--base-dir", base, "--port", String(port), "--host", "127.0.0.1", project], {
  env: { ...process.env, T3_DEV_REPLAY_AGENT: agentScript },
  detached: true,
});
for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (log += chunk));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, read, ms = 60_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await read();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}\n${log.slice(-3000)}`);
    await sleep(200);
  }
};

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const proof = (claims) => {
  const signed = `${b64({ alg: "EdDSA", typ: "t3-relay-hook-delivery+jwt" })}.${b64(claims)}`;
  return `${signed}.${sign(null, Buffer.from(signed), privateKey).toString("base64url")}`;
};

try {
  const token = await until("pairing token", () => /^Token: (\S+)$/m.exec(log)?.[1]);
  const rpc = await Rpc.connect(origin, await exchange(origin, token));
  const projectId = await createProject(rpc, project);
  const environmentId = readFileSync(path.join(base, "userdata/environment-id"), "utf8").trim();
  const { task } = await rpc.call("scheduledTasks.upsert", {
    title: "Hook", prompt: "Say {{body.word}}", enabled: true, projectId,
    schedule: { type: "webhook", signature: null, maxDeliveryAgeMinutes: 5 },
    workspaceStrategy: { type: "root" }, modelSelection: { instanceId: "devReplay", model: "command-output" },
    runtimeMode: "full-access", interactionMode: "default", commandId: "relay-hook",
  });
  console.log("url", task.webhook.url?.replace(/[^/]+$/, "<token>"));

  const post = async (label, deliveryId, receivedAt, hookId = task.id) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: "https://relay.test", aud: `t3-env:${environmentId}`, sub: environmentId, jti: randomUUID(), iat: now, exp: now + 3600, environmentId, deliveryId, receivedAt, hookId };
    const response = await fetch(`${origin}${task.webhook.path}`, {
      method: "POST",
      body: JSON.stringify({ word: label }),
      headers: { "content-type": "application/json", "x-t3-relay-delivery": proof(claims), "x-t3-relay-delivery-id": deliveryId, "x-t3-relay-received-at": receivedAt },
    });
    const body = (await response.text()).replace(/delivery:[0-9a-f-]{36}/, "delivery:<uuid>");
    console.log(label, response.status, response.headers.get("x-t3-hook-outcome"), body);
  };
  const fresh = new Date(Date.now() - 60_000).toISOString();
  const late = new Date(Date.now() - 600_000).toISOString();
  await post("vouched", "one", fresh);
  await post("repeat", "one", fresh);
  await post("late", "two", late);
  await post("late-repeat", "two", late);
  await post("forged", "three", late, "another-task");
  const { deliveries } = await rpc.call("scheduledTasks.listWebhookDeliveries", { id: task.id, acceptAnyOutcome: true });
  console.log("log", JSON.stringify(deliveries.map((d) => [d.id.replace(/delivery:[0-9a-f-]{36}/, "delivery:<uuid>"), d.outcome, d.receivedAt === fresh ? "relay time" : d.receivedAt === late ? "late time" : "server time"]).sort()));
} finally {
  const gone = new Promise((resolve) => server.once("exit", resolve));
  process.kill(-server.pid, "SIGKILL");
  await gone;
  rmSync(base, { recursive: true, force: true });
}
