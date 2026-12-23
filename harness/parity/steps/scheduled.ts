import { createHmac } from "node:crypto";
import { CLAUDE_MODEL } from "../../lib/server.ts";
import type { Group } from "./index.ts";

export const scheduledGroups: Group[] = [
  {
    name: "scheduled",
    async run(t) {
      // Saving does not look the project up, so this runs before projects can be created.
      const projectId = "parity-project";
      const task = (schedule: unknown, extra: Record<string, unknown> = {}) => ({
        title: "Nightly",
        prompt: "Say hello",
        enabled: true,
        schedule,
        projectId,
        workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "claudeAgent", model: CLAUDE_MODEL },
        runtimeMode: "full-access",
        interactionMode: "default",
        ...extra,
      });
      await t.stream("scheduledTasks.subscribe", {}, { label: "empty" });
      const daily = await t.call("scheduledTasks.upsert", task({ type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 3] }, { commandId: "parity-daily" }));
      const id = daily.task.id;
      await t.call("scheduledTasks.upsert", task({ type: "fixed_time", timeOfDay: "9:30", weekdays: [3, 1] }, { commandId: "parity-daily", title: "Renamed" }), { label: "same schedule" });
      await t.call("scheduledTasks.upsert", task({ type: "interval", everyMs: 1 }), { label: "interval too short" });
      await t.call("scheduledTasks.upsert", task({ type: "once", runAt: "2001-01-01T00:00:00Z" }), { label: "past one-time" });
      await t.call("scheduledTasks.upsert", task({ type: "once", runAt: "2090-02-28T23:59:00+01:00" }, { commandId: "parity-once" }), { label: "one-time" });
      await t.call("scheduledTasks.upsert", task({ type: "interval", everyMs: 3_600_000 }, { commandId: "parity-thread", threadId: "nope" }), { label: "missing thread" });
      await t.call("scheduledTasks.upsert", task({ type: "interval", everyMs: 3_600_000 }, { id: "nope", requireExisting: true }), { label: "gone" });
      const hook = await t.call("scheduledTasks.upsert", task({ type: "webhook", signature: { header: "X-Sig", encoding: "hex", prefix: "sha256=", secret: "s3cret" } }, { commandId: "parity-hook" }), { label: "webhook", ignore: ["path"] });
      await t.call("scheduledTasks.upsert", task({ type: "webhook", signature: { header: "x-sig", encoding: "hex", prefix: "" } }, { commandId: "parity-nosecret" }), { label: "signature without secret" });
      await t.call("scheduledTasks.setEnabled", { id, enabled: false });
      await t.call("scheduledTasks.setEnabled", { id, enabled: true }, { label: "enable again" });
      await t.call("scheduledTasks.setEnabled", { id: "nope", enabled: true }, { label: "unknown" });
      await t.call("scheduledTasks.rotateWebhookToken", { id: hook.task.id }, { ignore: ["path"] });
      await t.call("scheduledTasks.rotateWebhookToken", { id }, { label: "not a webhook" });
      // Deliveries that never start a run answer the same whether or not turns can.
      const signed = (body: string) => `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
      const filtered = await t.call("scheduledTasks.upsert", task({ type: "webhook", signature: { header: "x-sig", encoding: "hex", prefix: "sha256=", secret: "s3cret" }, filters: [{ path: "body.action", op: "equals", value: "opened" }] }, { commandId: "parity-filter" }), { label: "filtered hook", ignore: ["path"] });
      const url = filtered.task.webhook.path;
      const body = JSON.stringify({ action: "closed" });
      await t.http("HTTP hooks", "POST", url.replace(/[^/]+$/, "wrong"), { body, label: "wrong token" });
      await t.http("HTTP hooks", "POST", url, { body, headers: { "x-sig": "sha256=00" }, label: "bad signature" });
      await t.http("HTTP hooks", "POST", url, { body, headers: { "x-sig": signed(body), "content-type": "application/json" }, label: "filtered", ignore: ["deliveryId"] });
      await t.call("scheduledTasks.setEnabled", { id: filtered.task.id, enabled: false }, { label: "disable hook", ignore: ["path"] });
      await t.http("HTTP hooks", "POST", url, { body, headers: { "x-sig": signed(body), authorization: "Bearer abc" }, label: "disabled" });
      await t.call("scheduledTasks.listWebhookDeliveries", { id: filtered.task.id, acceptAnyOutcome: true }, { label: "after requests", ignore: ["id", "receivedAt"] });
      await t.call("scheduledTasks.runNow", { id: hook.task.id }, { label: "webhook run now" });
      await t.call("scheduledTasks.runNow", { id: "nope" }, { label: "unknown run now" });
      await t.call("scheduledTasks.listWebhookDeliveries", { id: hook.task.id });
      await t.call("scheduledTasks.getWebhookDelivery", { id: hook.task.id, deliveryId: "nope" });
      await t.stream("scheduledTasks.subscribe", {}, { label: "with tasks", ignore: ["path"] });
      await t.call("scheduledTasks.delete", { id });
      await t.call("scheduledTasks.delete", { id }, { label: "delete twice" });
      // Starting a thread needs a project, so this is last: it stops here until projects can be made.
      const real = await t.call("scheduledTasks.upsert", task({ type: "interval", everyMs: 3_600_000 }, { commandId: "parity-real", projectId: await t.projectId(), enabled: false }), { label: "real project", ignore: ["nextRunAt"] });
      await t.call("scheduledTasks.runNow", { id: real.task.id }, { shape: true, label: "real run" });
    },
  },
];
