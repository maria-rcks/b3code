# Run in a disposable copy of the T3 Code checkout: python3 patch.py <checkout>
import os, re, sys, shutil
here = os.path.dirname(os.path.abspath(__file__)); root = sys.argv[1]
base = root + '/apps/server/src/orchestration-v2/Adapters/'
p = base + 'CodexAdapterV2.ts'
s = open(p).read()
def sub(a, b, n=1):
    global s
    assert s.count(a) >= 1, a[:90]
    s = s.replace(a, b, n)
s = 'import * as Rec from "./recordCodex.ts";\n' + s
sub('? DateTime.nowUnsafe()', '? Rec.now()')
sub('  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;', '  const outerMcpSessions = yield* McpProviderSessions.McpProviderSessions;')
sub('  yield* mcpSessions.showsApprovalRequests', '  yield* outerMcpSessions.showsApprovalRequests')
# The session-independent helpers move inside openSession, where the recorder lives.
a = s.index('  const gatewaySignInRequired = (threadId: ThreadId'); b = s.index('  const { clientFactory, digest, fileSystem, idAllocator, serverConfig } = adapterOptions;')
helpers = s[a:b]; s = s[:a] + s[b:]
sub('  const { clientFactory, digest, fileSystem, idAllocator, serverConfig } = adapterOptions;\n  const continuationRequests = adapterOptions.continuationRequests;', '  const { clientFactory, digest, fileSystem, serverConfig } = adapterOptions;')
sub('''      function* (input) {
        const scope = yield* Scope.Scope;''', '''      function* (input) {
        const rec = Rec.begin({
          instanceId: outerOptions.instanceId, subscriptionSharing: outerOptions.resolveRuntime !== undefined,
          continuation: outerOptions.continuationRequests !== undefined, usage: outerOptions.onUsageLimits !== undefined,
          compatibility: outerOptions.compatibility !== undefined, timeZone: outerOptions.environment.TZ ?? null,
          models: outerOptions.models !== undefined, stops: outerOptions.watchCommandStops !== undefined,
        });
        const adapterOptions = { ...outerOptions,
          ...(outerOptions.models === undefined ? {} : { models: rec.host("models", outerOptions.models) }),
          ...(outerOptions.onUsageLimits === undefined ? {} : { onUsageLimits: rec.usage(outerOptions.onUsageLimits) }),
          ...(outerOptions.compatibility === undefined ? {} : { compatibility: (v: string) => rec.host("compatibility", outerOptions.compatibility!(v)) }),
          ...(outerOptions.watchCommandStops === undefined ? {} : { watchCommandStops: rec.stops(outerOptions.watchCommandStops) }),
        } as CodexAdapterV2Options;
        const mcpSessions: typeof outerMcpSessions = rec.mcp(outerMcpSessions);
        const idAllocator: typeof adapterOptions.idAllocator = rec.ids(outerOptions.idAllocator);
        const continuationRequests: typeof adapterOptions.continuationRequests = rec.offers(outerOptions.continuationRequests);
''' + helpers + '''        yield* rec.open(input);
        yield* Effect.addFinalizer((exit) => exit._tag === "Failure" ? Effect.void : Effect.void);
        const scope = yield* Scope.Scope;''')
sub('  adapterOptions: CodexAdapterV2Options,\n) {', '  outerOptions: CodexAdapterV2Options,\n) {\n  const adapterOptions = outerOptions;')
sub('        const client = yield* clientFactory.open({', '        const client: CodexClient.CodexAppServerClient["Service"] = rec.client(yield* clientFactory.open({')
sub('''          environment: resolvedRuntime?.environment ?? adapterOptions.environment,
        });''', '''          environment: resolvedRuntime?.environment ?? adapterOptions.environment,
        }));''')
sub('          Queue.offer(events, event).pipe(Effect.asVoid);', '          rec.log({ event }).pipe(Effect.andThen(Queue.offer(events, event)), Effect.asVoid);')
sub('            return Queue.fail(\n              events,', '            return Effect.andThen(rec.log({ stream_failed: String((cause as any)?.message ?? cause) }), Queue.fail(\n              events,')
sub('''                cause,
              }),
            );
          });
        const rejectIfRetired''', '''                cause,
              }),
            ));
          });
        const rejectIfRetired''')
sub('const promptSuggestionsEnabled = input.promptSuggestions ?? Effect.succeed(false);', 'const promptSuggestionsEnabled = rec.host("prompt_suggestions", input.promptSuggestions ?? Effect.succeed(false));')
sub('                          snapshotMcpApp({', '                          rec.host("mcp_app", snapshotMcpApp({')
sub('''                            contents: response.contents,
                          }),''', '''                            contents: response.contents,
                          })),''')
sub('        return runtime;\n      },\n      (effect, input) =>', '        return (yield* rec.opened(runtime)) as typeof runtime;\n      },\n      (effect, input) =>')
# Prompts: attachments and extracted documents are the host's.
s = s.replace('yield* toCodexInput(turnInput)', 'yield* rec.host("codex_input", toCodexInput(turnInput))')
s = s.replace('nativeThreadId, toCodexInput(turnInput));', 'nativeThreadId, rec.host("codex_input", toCodexInput(turnInput)) as ReturnType<typeof toCodexInput>);')
sub('''                ? toCodexInput({
                    ...turnInput,''', '''                ? rec.host("codex_input", toCodexInput({
                    ...turnInput,''')
sub('''Start working on it now: ${command.objective}`,
                    },
                  })''', '''Start working on it now: ${command.objective}`,
                    },
                  })) as ReturnType<typeof toCodexInput>''')
sub('delivered = yield* HttpClient.get(callback)', 'delivered = yield* rec.host("oauth_callback", HttpClient.get(callback)')
sub('''                  Effect.as(true),
                  Effect.orElseSucceed(() => false),
                );
              }
              const succeeded''', '''                  Effect.as(true),
                  Effect.orElseSucceed(() => false),
                ));
              }
              const succeeded''')
os.unlink(p); open(p, 'w').write(s)
shutil.copy(here + '/recordCodex.ts', base + 'recordCodex.ts')
