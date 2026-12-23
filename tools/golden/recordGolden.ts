// Records the calls each ProviderAdapterV2 receives and the events it emits, as ndjson.
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";

export function recordingRegistry<E, R>(
  name: string,
  layer: Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2, E, R>,
): Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2, E, R> {
  const dir = process.env.T3_RECORD_GOLDEN;
  if (!dir) return layer;
  NodeFS.mkdirSync(dir, { recursive: true });
  const file = `${dir}/${name.replaceAll("/", "__")}.golden.ndjson`;
  NodeFS.writeFileSync(file, "");
  const log = (line: unknown) => NodeFS.appendFileSync(file, `${JSON.stringify(line)}\n`);
  const wrapRuntime = (runtime: any): any => {
    const out: any = {};
    for (const [key, value] of Object.entries(runtime)) {
      if (key === "events") {
        out.events = (value as Stream.Stream<unknown, unknown>).pipe(
          Stream.tap((event) => Effect.sync(() => log({ event }))),
        );
      } else if (typeof value === "function" && !["getModelContextWindow", "canReuseContextUsage", "normalizeThreadLoadModelSelection"].includes(key)) {
        out[key] = (input: unknown) => {
          const effect = (value as any)(input);
          if (!Effect.isEffect(effect)) return effect;
          return Effect.suspend(() => {
            log({ call: key, input });
            return (effect as Effect.Effect<unknown, unknown, unknown>).pipe(
              Effect.tap((result) => Effect.sync(() => log({ result: key, value: result ?? null }))),
              Effect.tapError((error) =>
                Effect.sync(() => log({ failed: key, error: { ...(error as object), message: (error as Error).message } })),
              ),
            );
          });
        };
      } else {
        out[key] = value;
      }
    }
    return out;
  };
  return Layer.effect(
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Effect.gen(function* () {
      const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const cache = new Map<string, any>();
      return ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
        ...registry,
        get: (instanceId) =>
          registry.get(instanceId).pipe(
            Effect.map((adapter) => {
              let wrapped = cache.get(instanceId);
              if (wrapped) return wrapped;
              wrapped = {
                ...adapter,
                openSession: (input: any) =>
                  Effect.suspend(() => {
                    log({ call: "openSession", input });
                    return adapter.openSession(input).pipe(
                      Effect.tap((runtime) =>
                        Effect.gen(function* () {
                          log({ result: "openSession", value: runtime.providerSession });
                          log({ capabilities: yield* adapter.getCapabilities() });
                        }),
                      ),
                      Effect.map(wrapRuntime),
                    );
                  }),
              };
              cache.set(instanceId, wrapped);
              return wrapped;
            }),
          ),
      });
    }),
  ).pipe(Layer.provide(layer));
}
