// node oracle.ts <file>...: replays each database's event log through the TypeScript
// ProjectionStore into `<file>.expected`. Runs from the checkout's apps/server/<dir>.
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeServices } from "@effect/platform-node";
import * as EventStore from "../src/orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../src/persistence/Sqlite.ts";

const database = (file: string) => Sqlite.layerFromPath(file).pipe(Layer.provide(NodeServices.layer));

for (const file of process.argv.slice(2)) {
  const read = Effect.gen(function* () {
    const store = yield* EventStore.EventStoreV2;
    return Array.from(yield* Stream.runCollect(store.read()));
  }).pipe(Effect.provide(EventStore.layer.pipe(Layer.provide(database(file)))));
  const replay = (events: ReadonlyArray<any>) =>
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* Effect.forEach(events, (stored) => store.apply(stored.event), { concurrency: 1, discard: true });
    }).pipe(Effect.provide(ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(database(`${file}.expected`)))));
  await Effect.runPromise(read.pipe(Effect.flatMap(replay)) as Effect.Effect<void>).catch((error) => {
    console.error(`${file}: ${String((error as any)?.cause?.cause ?? (error as any)?.cause ?? error).slice(0, 400)}`);
    process.exitCode = 1;
  });
}
