import os
R=os.path.expanduser('~/w-opencode2/t3code/')
def edit(p,subs):
    s=open(R+p).read()
    for a,b in subs:
        assert a in s,(p,a[:80]); s=s.replace(a,b,1)
    os.unlink(R+p); open(R+p,'w').write(s)
edit('apps/server/src/orchestration-v2/Adapters/OpenCode2AdapterV2.testkit.ts',[
 ('import * as OpenCode2Adapter from','import * as Rec from "./recordUnit.ts";\nimport * as OpenCode2Adapter from'),
 ('    const controller = new OpenCodeReplayController(transcript);','    const controller = new OpenCodeReplayController(transcript);\n    Rec.watch(controller);'),
 ('    const fileSystem = options?.fileSystem ?? (yield* FileSystem.FileSystem);','    Rec.begin(entries, options);\n    const fileSystem = options?.fileSystem ?? (yield* FileSystem.FileSystem);'),
 ('    return yield* adapter.openSession({\n      threadId: ThreadId.make("thread:opencode2-adapter"),','    const sessionInput = {\n      threadId: ThreadId.make("thread:opencode2-adapter"),'),
 ('        cwd: "/work/opencode2",\n      },\n    });','        cwd: "/work/opencode2",\n      },\n    } as const;\n    return Rec.wrap(yield* adapter.openSession(sessionInput as any), sessionInput);'),
])
A='packages/provider-opencode/src/server/v2/adapter.ts'
rec='(globalThis as any).__t3record?.'
edit(A,[
 ('''      Queue.offer(events, event).pipe(Effect.asVoid);''','''      Effect.suspend(() => { %s({ event }); return Queue.offer(events, event).pipe(Effect.asVoid); });'''%rec),
 ('''  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;''','''  const realMcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const mcpSessions: typeof realMcpSessions = {
    ...realMcpSessions,
    read: (id) => realMcpSessions.read(id).pipe(Effect.tap((value) => Effect.sync(() => %s({ host: "mcp_session", key: id, value: value === undefined ? null : { ...value, capabilities: value.capabilities === undefined ? undefined : [...value.capabilities] } })))),
    takeToolResult: (id: any, tool: any, input: any) => (realMcpSessions as any).takeToolResult(id, tool, input).pipe(Effect.tap((value: any) => Effect.sync(() => %s({ host: "take_tool_result", key: `${id}\\n${tool}\\n${JSON.stringify(input)}`, value: value ?? null })))),
    takeHtmlRender: (id: any, input: any) => (realMcpSessions as any).takeHtmlRender(id, input).pipe(Effect.tap((value: any) => Effect.sync(() => %s({ host: "take_html_render", key: `${id}\\n${JSON.stringify(input)}`, value: value ?? null })))),
  } as any;'''%(rec,rec,rec)),
 ('''  const host = yield* ProviderHost.ProviderHost;''','''  const realHost = yield* ProviderHost.ProviderHost;
  const host: typeof realHost = {
    ...realHost,
    resolveAttachmentPath: (a: any) => { const value = realHost.resolveAttachmentPath(a); %s({ host: "attachment_path", key: a.id, value }); return value; },
    ...(realHost.resolveExtractedTextPath === undefined ? {} : { resolveExtractedTextPath: (p: string) => realHost.resolveExtractedTextPath!(p).pipe(Effect.tap((value) => Effect.sync(() => %s({ host: "extracted_text_path", key: p, value: value ?? null })))) }),
  } as any;'''%(rec,rec)),
 ('''        const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));''','''        const exists = yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false));
        %s({ host: "file_exists", key: path, value: exists });'''%rec),
 ("""      yield* continuationRequests.offer({""","""      (globalThis as any).__t3record?.({ offer: wake.messageId });
      yield* continuationRequests.offer({"""),
 ('              yield* handleEvent(event);','              (globalThis as any).__t3handled += 1;\n              yield* handleEvent(event);'),
 ('''        if (Option.isSome(image)) files.push(image.value);''','''        if (!connection.external) %s({ host: "read_image", key: previewPath, value: Option.isSome(image) ? image.value : null });
        if (Option.isSome(image)) files.push(image.value);'''%rec),
])
