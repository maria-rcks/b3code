// What a config subscriber with `providerStatusDeltas` receives when one instance changes, on both
// servers: the event types and which lists each delta carries.
//   harness/run.sh <vm> 'T3_BLOOD=<binary> node status-deltas.ts'
import { sleep } from "./lib/clock.ts";
import { session } from "./lib/client.ts";
import { start, target } from "./lib/server.ts";

const answers: Record<string, string[]> = {};
for (const name of ["ts-src", "blood"]) {
  const server = await start(target(name), 9);
  const { rpc } = await session(server);
  const seen: string[] = [];
  let lists = 0;
  const watch = rpc.subscribe(
    "subscribeServerConfig",
    { providerStatusDeltas: true },
    () => false,
    (event: any) => {
      if (event.type === "providerStatuses") seen.push("providerStatuses");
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
  answers[name] = [...new Set(seen)].sort();
  console.log(name.padEnd(8), JSON.stringify(answers[name]), `events=${lists}`);
  await server.stop();
}
const same = JSON.stringify(answers["ts-src"]) === JSON.stringify(answers.blood);
console.log(same ? "all the same" : "differ");
process.exit(same ? 0 : 1);
