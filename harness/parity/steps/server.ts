import { randomUUID } from "node:crypto";
import { CLAUDE_MODEL } from "../../lib/server.ts";
import type { Group } from "./index.ts";

const usage = { sinceDay: "2026-01-01", untilDay: "2026-01-31", timeZone: "UTC" };

export const serverGroups: Group[] = [
  {
    name: "server",
    async run(t) {
      await t.call("server.probe", {}, { ignore: ["serverTime"] });
      await t.call("server.getConfig", {}, { shape: true, label: "shape" });
      await t.call("server.getSettings", {});
      await t.call("server.discoverSourceControl", {}, { shape: true, sort: true });
      await t.call("server.refreshProviders", { omitProviders: true }, {});
      await t.call("server.refreshProviders", { instanceId: "nope" }, { label: "unknown instance", shape: true });
      await t.call("server.getProviderRuntimeModeLimits", { instanceId: "claudeAgent", cwd: t.project });
      await t.call("server.getHostResources", {}, { shape: true });
      await t.call("server.getProcessDiagnostics", {}, { shape: true });
      await t.call("server.getTraceDiagnostics", {}, { shape: true });
      await t.call("server.getProcessResourceHistory", { windowMs: 60_000, bucketMs: 5_000 }, { shape: true });
      await t.call("server.getResourceTelemetryHistory", { windowMs: 60_000, bucketMs: 5_000 }, { shape: true });
      await t.call("server.retryResourceTelemetry", {}, { shape: true });
      await t.call("server.getUsageSummary", usage, { shape: true });
      await t.call("server.reportClientActivity", {
        clientId: "harness",
        clientKind: "web",
        visible: true,
        focused: true,
        recentlyInteracted: true,
        scopes: [],
        observedAt: new Date().toISOString(),
      });
      await t.call("server.signalProcess", { pid: 999_999, startTimeMs: 1, signal: "SIGINT" });
      await t.call("server.checkSecretSource", { source: { provider: "nope", reference: "x" } });
      await t.call("server.checkOtlpEndpoint", { signal: "traces", url: "http://127.0.0.1:1" }, { shape: true });
      await t.call("server.listTextGeneratorModels", { id: "nope" }, {});
      await t.call("server.prepareTriage", { client: { label: "harness" } }, { shape: true });
      await t.stream("server.getStorageCleanupReport", {}, {});
      await t.call("server.runStorageCleanup", {}, { shape: true });
      await t.stream("server.getDatabaseStorage", {}, { shape: true });
      await t.call("tools.list", { projectId: await t.projectId() }, { shape: true });
      await t.call("tools.agentMcpServers", {});
      await t.call("server.updateProvider", { provider: "claudeAgent", instanceId: "nope" });
      await t.call("server.getNpmRelease", { spec: "not a spec!!" });
      // These change the install or reach the network, so only their permission check is compared.
      await t.denied("server.updateServer", { targetVersion: "0.0.0" });
      await t.denied("server.updateServerWithProgress", { targetVersion: "0.0.0" });
      await t.denied("server.commitDesktopUpdate", { requestId: "nope" });
      await t.denied("server.reclaimDatabaseSpace", {});
      await t.denied("server.refreshUsageRates", {});
      await t.denied("server.searchAcpRegistry", { query: "x" });
      await t.denied("server.prepareAcpRegistryAgent", { agentId: "nope" });
    },
  },
  {
    name: "settings",
    async run(t) {
      await t.call("server.updateSettings", { patch: { defaultAutoPull: true, branchNamePrefix: "harness/" } });
      await t.call("server.getSettings", {}, { label: "after update" });
      await t.call("server.updateSettings", { patch: { defaultAutoPull: false, branchNamePrefix: "t3/" } }, { label: "revert" });
      await t.call("server.updateSettings", { patch: { sidebarAutoSettleAfterDays: "bad" } }, { label: "invalid" });
      await t.call(
        "server.updateSettings",
        {
          patch: {},
          providerInstanceMutation: { operation: "create", instanceId: "second", instance: { driver: "claudeAgent", displayName: "Second", enabled: false } },
        },
        { label: "add instance" },
      );
      await t.call("server.updateSettings", { patch: {}, providerInstanceMutation: { operation: "remove", instanceId: "second" } }, { label: "remove instance" });
    },
  },
  {
    name: "keybindings",
    async run(t) {
      await t.call("server.upsertKeybinding", { key: "mod+shift+9", command: "terminal.toggle" });
      await t.call("server.upsertKeybinding", { key: "mod+shift+8", command: "terminal.split", when: "!(" }, { label: "bad when" });
      await t.call("server.removeKeybinding", { key: "mod+shift+9", command: "terminal.toggle" });
    },
  },
  {
    name: "subscriptions",
    async run(t) {
      await t.stream("subscribeServerConfig", {}, { shape: true, until: (i) => i.type === "snapshot" });
      await t.stream("subscribeServerLifecycle", {}, { shape: true });
      await t.stream("subscribeAuthAccess", {}, { shape: true });
      await t.stream("subscribeResourceTelemetry", {}, { shape: true });
      await t.stream("subscribeHtmlPreviewTheme", { threadId: "nope", theme: { appearance: "dark", colors: {} } }, {});
      await t.stream("subscribeDiscoveredLocalServers", {}, { shape: true });
      await t.stream("subscribeDeviceState", {}, { shape: true });
      await t.stream("workflows.counts", {}, {});
    },
  },
  {
    name: "provider",
    async run(t) {
      const instanceId = "nope";
      await t.call("provider.auth.start", { instanceId });
      await t.call("provider.auth.complete", { instanceId, flowId: "f", callbackUrl: "http://localhost/cb" });
      await t.call("provider.auth.respond", { instanceId, flowId: "f", interactionId: "i", response: { type: "browser", action: "decline" } });
      await t.call("provider.auth.cancel", { instanceId, flowId: "f" });
      await t.call("provider.auth.removeMethod", { instanceId, methodId: "m" });
      await t.call("provider.auth.logout", { instanceId });
      await t.stream("provider.auth.subscribe", { instanceId }, {});
      await t.call("provider.chatgpt.reconnect-profile", { instanceId, methodId: "m" });
      await t.denied("provider.chatgpt.import-profile", {
        instanceId,
        profile: {
          registration: { clientId: "c" },
          credentials: { clientId: "c", accessToken: "a", refreshToken: null, idToken: "i", issuer: "x", expiresAt: 1, earliestRefreshAt: null, scopes: [], subject: "s", email: null },
        },
      });
      await t.stream("provider.chatgpt.handoff.subscribe", { instanceId, environmentId: "e", attemptId: "a", returnUrl: "http://localhost", profile: null }, {});
      await t.call("provider.consumeResetCredit", { instanceId });
      await t.denied("provider.install.start", { instanceId: "codex" });
      await t.call("provider.install.cancel", { instanceId, operationId: "o" });
      await t.call("provider.install.remove", { instanceId });
      await t.stream("provider.install.subscribe", { instanceId }, {});
      await t.call("provider.uploadFeedback", { threadId: "nope" });
      await t.call("provider.mcpSignIn.start", { threadId: "nope", providerThreadId: "p", server: "s" });
      await t.call("provider.mcpSignIn.complete", { threadId: "nope", providerThreadId: "p", server: "s", callbackUrl: "http://localhost/cb" });
    },
  },
  {
    name: "acp",
    async run(t) {
      const instanceId = "devReplay";
      const projectId = await t.projectId();
      await t.call("server.listAcpRegistrySessions", { instanceId, projectId }, { shape: true });
      await t.call("server.importAcpRegistrySession", { instanceId, projectId, sessionId: "nope" });
      await t.call("server.deleteAcpRegistrySession", { instanceId, projectId, sessionId: "nope" });
      await t.call("server.listAcpRegistryProviders", { instanceId, projectId }, { shape: true });
      await t.call("server.setAcpRegistryProvider", { instanceId, projectId, providerId: "p", apiType: "openai", baseUrl: "http://127.0.0.1:1" });
      await t.call("server.disableAcpRegistryProvider", { instanceId, projectId, providerId: "p" });
      await t.call("server.logoutAcpRegistry", { instanceId: "nope" });
      await t.call("server.acceptAcpRegistryUrlAuth", { instanceId, elicitationId: "nope" });
      await t.call("server.uninstallAcpRegistryManagedBinary", { agentId: "nope" });
    },
  },
  {
    name: "mcp",
    async run(t) {
      await t.call("mcpGateway.servers", {});
      await t.call("mcpGateway.serverIcons", {});
      await t.call("mcpGateway.signIn.start", { server: "nope" });
      await t.call("mcpGateway.signIn.complete", { server: "nope", callbackUrl: "http://localhost/cb" });
      await t.call("mcpGateway.signOut", { server: "nope" });
      const at = { threadId: "nope", itemId: "nope" };
      await t.call("mcpApps.toolInfo", { ...at, name: "x" });
      await t.call("mcpApps.callTool", { ...at, name: "x", arguments: {} });
      await t.call("mcpApps.readResource", { ...at, uri: "ui://x" });
      await t.call("mcpApps.updateModelContext", { ...at, conversationThreadId: "nope" });
    },
  },
  {
    name: "scheduledTasks",
    async run(t) {
      const projectId = await t.projectId();
      const task = {
        id: "harness-task",
        title: "nightly",
        prompt: "Say hello. bench-run-700",
        enabled: false,
        schedule: { type: "fixed_time", timeOfDay: "03:00" },
        projectId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "claudeAgent", model: CLAUDE_MODEL },
        runtimeMode: "full-access",
        interactionMode: "default",
      };
      const volatile = { ignore: ["nextRunAt"] };
      await t.call("scheduledTasks.upsert", task, volatile);
      await t.stream("scheduledTasks.subscribe", {}, volatile);
      await t.call("scheduledTasks.setEnabled", { id: task.id, enabled: true }, volatile);
      await t.call("scheduledTasks.setEnabled", { id: task.id, enabled: false }, { ...volatile, label: "disable" });
      await t.call("scheduledTasks.runNow", { id: task.id }, { shape: true });
      await t.call("scheduledTasks.upsert", { ...task, id: "hook", schedule: { type: "webhook" } }, { shape: true, label: "webhook" });
      await t.call("scheduledTasks.rotateWebhookToken", { id: "hook" }, { shape: true });
      await t.call("scheduledTasks.listWebhookDeliveries", { id: "hook" });
      await t.call("scheduledTasks.getWebhookDelivery", { id: "hook", deliveryId: "nope" });
      await t.call("scheduledTasks.upsert", { ...task, id: "bad", schedule: { type: "interval", everyMs: -1 } }, { label: "invalid" });
      await t.call("scheduledTasks.setEnabled", { id: "nope", enabled: true }, { label: "missing" });
      await t.call("scheduledTasks.delete", { id: "hook" });
      await t.call("scheduledTasks.delete", { id: task.id }, { label: "second" });
      await t.call("scheduledTasks.delete", { id: randomUUID() }, { label: "missing" });
    },
  },
  {
    name: "workflows",
    async run(t) {
      await t.call("server.updateSettings", { patch: { workflowsEnabled: true } }, { shape: true, label: "enable workflows" });
      await t.call("workflows.getDefinition", {}, { shape: true });
      await t.call("workflows.saveDefinition", { name: "harness", source: "not a workflow" });
      await t.call("workflows.deleteDefinition", { name: "harness" });
      await t.stream("workflows.subscribe", {}, {});
      await t.call("workflows.get", { runId: "nope" });
      await t.call("workflows.about", { subject: "nope" });
      await t.call("workflows.answer", { runId: "nope", name: "n", choice: "c" });
      await t.call("workflows.resume", { runId: "nope" });
      await t.call("workflows.cancel", { runId: "nope" });
    },
  },
  {
    name: "device",
    async run(t) {
      await t.call("device.configure", { enabled: false }, { shape: true });
      await t.call("device.list", { inspectOnly: true }, { shape: true });
      await t.call("device.testHost", { id: "h", label: "h", target: "nobody@127.0.0.1", port: 1 }, { shape: true });
      await t.call("device.easAccount", { hostId: "nope" });
      await t.call("device.simlockIdentity", { gatewayUrl: "http://127.0.0.1:1", agentToken: "x" }, { shape: true });
      const d = { deviceId: "nope", platform: "ios" };
      await t.call("device.open", { threadId: "nope", ...d });
      await t.call("device.close", { threadId: "nope" });
      await t.call("device.shutdown", d);
      await t.call("device.detail", { deviceId: "nope" });
      await t.call("device.action", { deviceId: "nope", type: "shake" });
    },
  },
  {
    name: "cloud",
    async run(t) {
      await t.call("cloud.getRelayClientStatus", {}, { shape: true });
      await t.denied("cloud.installRelayClient", {});
    },
  },
];
