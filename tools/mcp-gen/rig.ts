// The TypeScript `/mcp` server, unmodified, with every service it does not need for the protocol
// replaced by one that dies. A bearer token is base64url JSON naming the caller, so one process
// answers for every capability combination. Run it from a T3 Code checkout: see run.sh.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";
import { McpSchema } from "effect/ai";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import * as ServerSettings from "../serverSettings.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ServerConfig from "../config.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as AnalyticsService from "../telemetry/AnalyticsService.ts";

const root = NodePath.resolve(import.meta.dirname, "../../../..");

/** Every `Context.Service` id in the server and its packages. */
const serviceIds = () => {
  const ids = new Set<string>();
  const walk = (dir: string) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("__")) continue;
      const path = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts") && !entry.name.includes(".test")) {
        const text = NodeFS.readFileSync(path, "utf8");
        if (!text.includes("Context.Service")) continue;
        for (const match of text.matchAll(/>\(\)\(\s*"([^"]+)"/g)) ids.add(match[1]!);
      }
    }
  };
  walk(NodePath.join(root, "apps/server/src"));
  walk(NodePath.join(root, "packages"));
  return ids;
};

const unported = (name: string): any =>
  new Proxy(
    {},
    {
      get: (_, key) => {
        if (key === "then" || typeof key === "symbol") return undefined;
        const die = Effect.die(`rig: ${name}.${String(key)}`);
        // Services are used both as `service.method(...)` and as `yield* service.value`.
        return Object.assign(() => die, die);
      },
    },
  );

const stubs = Layer.succeedContext(
  Context.makeUnsafe<any>(new Map([...serviceIds()]
      // Built inside the MCP server itself; a stub would shadow the real one.
      .filter((id) => id !== "t3/mcp/McpToolExposure")
      .map((id) => [id, unported(id)]))),
);

interface Spec {
  thread?: string;
  subagent?: boolean;
  client?: {
    access?: string;
    linked?: boolean;
    label?: string;
  };
  capabilities?: ReadonlyArray<string>;
  linkedEnvironments?: boolean;
  agentFeedback?: "off" | "ask" | "auto";
  workflows?: boolean;
  forge?: boolean;
}

let current: Spec = {};

const scopeOf = (token: string): any => {
  let spec: Spec;
  try {
    spec = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  current = spec;
  const client = spec.client;
  return {
    environmentId: "environment-rig",
    requestNamespace: client ? `client:session-rig` : "provider-session-rig",
    thread: client
      ? undefined
      : {
          threadId: spec.thread ?? `thread-rig-forge-${spec.forge !== false}`,
          providerSessionId: "provider-session-rig",
          providerInstanceId: "codex",
          subagent: spec.subagent === true,
        },
    client: client
      ? {
          sessionId: "session-rig",
          label: client.label ?? "rig client",
          access: client.access ?? "full-access",
          linked: client.linked === true,
        }
      : undefined,
    // An outside client gets what `McpOAuth.layerMcpClientAuthenticator` grants: no issues.
    capabilities: new Set(
      spec.capabilities ?? ["orchestration", "worktree", "pull-requests", ...(client ? [] : ["issues"])],
    ),
    issuedAt: 1,
  };
};

const registry = Layer.succeed(McpSessionRegistry.McpSessionRegistry, {
  issue: () => Effect.die("rig: issue"),
  resolve: (token: string) => Effect.sync(() => scopeOf(token)),
  touch: () => Effect.void,
  revokeProviderSession: () => Effect.void,
  revokeThread: () => Effect.void,
  revokeAll: Effect.void,
} as any);

const settings = Layer.succeed(ServerSettings.ServerSettingsService, {
  ...unported("ServerSettings"),
  managedPolicy: undefined,
  getSettings: Effect.sync(() => ({
    linkedEnvironmentsEnabled: current.linkedEnvironments === true,
    agentFeedback: { mode: current.agentFeedback ?? "off" },
    workflowsEnabled: current.workflows === true,
  })),
} as any);

/** Threads that differ from a live one: `thread-supervised` asks first, the rest hold devices. */
const modesOf = (id: string): any => (id === "thread-supervised" ? { runtimeMode: "approval-required" } : id in shellOf && id !== "thread-running" ? { activeRunId: null } : {});
const shellOf: Record<string, any> = {
  "thread-idle": { title: "Idle", pendingBackgroundTasks: [{ kind: "command", taskId: "t", description: "vp run dev" }] },
  "thread-waking": { title: "Nightly check", pendingBackgroundTasks: [{ kind: "background_task", taskId: "claude-scheduled-wakeup" }] },
  "thread-running": { title: "F".repeat(70) },
};

const forge = Layer.mergeAll(
  Layer.succeed(PullRequestService.PullRequestService, {
    ...unported("PullRequestService"),
    servesProject: (projectId: string) => Effect.succeed(projectId === "project:forge-true"),
  } as any),
  Layer.succeed(ProjectionStore.ProjectionStoreV2, {
    ...unported("ProjectionStore"),
    getThreadShell: (id: string) =>
      Effect.succeed({
        ...liveThreadShell(id as any),
        projectId: id.endsWith("forge-false") ? "project:forge-false" : "project:forge-true",
      }),
  } as any),
  Layer.succeed(ThreadManagement.ThreadManagementService, {
    ...unported("ThreadManagement"),
    getThreadShell: (id: string) =>
      Effect.succeed(id === "thread-missing" || id === "thread-deleted" ? null : ({ ...liveThreadShell(id as any, modesOf(id)), ...shellOf[id] } as any)),
  } as any),
);

const quiet = Layer.mergeAll(
  McpProviderSessions.layer,
  Layer.succeed(AnalyticsService.AnalyticsService, {
    record: () => Effect.void,
    flush: Effect.void,
  } as any),
  Layer.succeed(McpHttpServer.McpClientAuthenticator, {
    authenticate: () => Effect.undefined,
  }),
);

const port = Number(process.env.RIG_PORT ?? 4999);
const extra: Layer.Layer<any, any, any> = process.env.RIG_AUTOMATION
  ? (await import("./automation.ts")).automation
  : (Layer.empty as any);

const server = HttpRouter.serve(McpHttpServer.layer, { disableLogger: true }).pipe(
  Layer.provide(registry),
  Layer.provide(quiet),
  Layer.provide(settings),
  Layer.provide(forge),
  Layer.provide(extra),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-rig-" })),
  Layer.provide(NodeHttpServer.layer(NodeHttp.createServer, { port, host: "127.0.0.1" })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provide(stubs),
);

console.log(`rig listening on http://127.0.0.1:${port}/mcp`);
Effect.runFork(
  Layer.launch(server as any).pipe(
    Effect.tapCause((cause) => Effect.sync(() => console.error(String(cause)))),
  ),
);
