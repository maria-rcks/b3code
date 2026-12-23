# Test only: adds POST /api/debug/browser to a throwaway copy of the TypeScript server, calling the
# automation broker the way a preview tool does, with no sign-in. The answer is the browser host's
# own result or error. Undo with `git checkout apps/server/src/server.ts`.
import sys

path = f"{sys.argv[1]}/apps/server/src/server.ts"
source = open(path).read()
route = '''const debugBrowserRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    yield* router.add(
      "POST",
      "/api/debug/browser",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const body = (yield* request.json) as any;
        const environmentId = yield* environment.getEnvironmentId;
        const answer = yield* broker
          .invoke({
            scope: {
              environmentId,
              thread: {
                threadId: body.threadId,
                providerSessionId: body.agent,
                providerInstanceId: "codex" as any,
              },
            } as any,
            operation: body.operation,
            input: body.input,
            ...(body.tabId === undefined ? {} : { tabId: body.tabId }),
            timeoutMs: body.timeoutMs ?? 15000,
          })
          .pipe(
            Effect.match({
              onSuccess: (result) => ({ ok: true, result: result ?? null }),
              // The error as a tool call encodes it, with its message.
              onFailure: (error: any) => ({
                ok: false,
                error: { ...JSON.parse(JSON.stringify(error)), message: error.message },
              }),
            }),
          );
        return HttpServerResponse.jsonUnsafe(answer);
      }),
    );
  }),
);

'''
line = 'import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";'
assert line in source
source = source.replace(line, 'import { FetchHttpClient, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";')
marker = "    PreviewTunnel.routeLayer,\n"
assert marker in source
source = source.replace(marker, marker + "    debugBrowserRoute,\n", 1)
first = source.index("\nconst ")
source = source[:first] + "\n" + route + source[first:]
open(path, "w").write(source)
