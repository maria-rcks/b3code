// What a config subscriber with `providerStatusDeltas` receives when one instance changes, on both
// servers: the event types and which lists each delta carries.
// Also the `/usage-limits` command, offered because a configured quota hub cannot be read.
//   harness/run.sh <vm> 'T3_BLOOD=<binary> node status-deltas.ts'
import { sleep } from "./lib/clock.ts";
import { session } from "./lib/client.ts";
import { start, target } from "./lib/server.ts";

const answers: Record<string, string[]> = {};
for (const name of ["ts-src", "blood"]) {
  const server = await start(target(name), 9, {
    settings: { usageLimitSources: { hub: { kind: "cliproxy", url: "http://127.0.0.1:9", managementKey: "k" } } },
  });
  const { rpc } = await session(server);
  const seen: string[] = [];
  let lists = 0;
  const commands = (p: any) => p?.slashCommands?.some((c: any) => c.name === "usage-limits");
  const watch = rpc.subscribe(
    "subscribeServerConfig",
    { providerStatusDeltas: true, usageLimitsCommand: true },
    () => false,
    (event: any) => {
      if (event.type === "providerStatuses") seen.push("providerStatuses");
      if (event.type === "providerStatusDeltas" && event.payload.providers.some(commands)) seen.push("delta with /usage-limits");
      if (event.type !== "providerStatusDeltas") return;
      lists++;
      const claude = event.payload.providers.find((p: any) => p.instanceId === "claudeAgent");
      const slugs = claude?.models?.map((m: any) => m.slug);
      if (slugs?.includes("custom-one")) seen.push("delta with the new model");
      if (claude && !("models" in claude) && !("skills" in claude)) seen.push("delta without unchanged lists");
    },
  );
  watch.catch?.(() => {});
  await sleep(12_000);
  await rpc.call("server.updateSettings", {
    patch: { providerInstances: { claudeAgent: { driver: "claudeAgent", config: { customModels: ["custom-one"] } } } },
  });
  await sleep(6_000);
  await rpc.call("server.refreshProviders", { instanceId: "claudeAgent" });
  await sleep(4_000);
  const config = await rpc.call("server.getConfig", {});
  if (config.providers.some(commands)) seen.push("getConfig lists it unasked");
  answers[name] = [...new Set(seen)].sort();
  console.log(name.padEnd(8), JSON.stringify(answers[name]), `events=${lists}`);
  await server.stop();
}
const same = JSON.stringify(answers["ts-src"]) === JSON.stringify(answers.blood);
console.log(same ? "all the same" : "differ");
process.exit(same ? 0 : 1);
