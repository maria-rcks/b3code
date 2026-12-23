const { step, sleep, wait, ask, invoke, title, tags, within, webhook, WebhookRequest, workflow } = T3;

const child = workflow("double", { version: 1, payload: Schema.Number, returns: Schema.Number }, (n) =>
  step("double", { returns: Schema.Number }, Effect.succeed(n * 2)),
);

export default workflow(
  "journal",
  { version: 1, payload: WebhookRequest, triggers: [webhook("go")], resumeAfter: [] },
  (request) =>
    Effect.gen(function* () {
      yield* title("Journal fixture");
      yield* tags(["a", "b"]);
      const one = yield* step("one", { returns: Schema.Struct({ n: Schema.Number, s: Schema.String }) }, Effect.succeed({ n: 1, s: "x" }));
      const tried = yield* step.try("tried", { returns: Schema.String }, Effect.fail("nope"));
      yield* sleep("rest", "2 seconds");
      const doubled = yield* invoke("twice", child, 21);
      const pooled = yield* within("builders", { limit: 1 }, step("pooled", { returns: Schema.String }, Effect.succeed("p")));
      const signal = yield* wait("poke", { returns: Schema.String, timeout: "3 seconds" });
      const answer = yield* ask("go", { title: "Ship?", choices: ["yes", "no"] });
      if (request.body === "fail") yield* step("boom", { returns: Schema.String }, Effect.fail("broken"));
      return { one, tried, doubled, pooled, signal: Option.getOrNull(signal), answer: Option.getOrNull(answer) };
    }),
);

// Fails once per pass until the server has resumed it twice.
workflow("failing", { version: 1, payload: WebhookRequest, triggers: [webhook("go")], resumeAfter: ["2 seconds"] }, () =>
  Effect.gen(function* () {
    yield* step("fine", { returns: Schema.Number }, Effect.succeed(1));
    yield* step("boom", { returns: Schema.String, retry: { times: 1 } }, Effect.fail("broken"));
  }),
);
