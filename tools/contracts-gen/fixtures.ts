// Seeds the corpus with values written by hand (schemas whose arbitraries cannot be sampled) and
// with every value the contracts package's own tests decode.
//   node fixtures.ts <captured.ndjson> <fixtures.json>
import * as fs from "node:fs";

const image = { type: "image", id: "a1", name: "x.png", mimeType: "image/png", sizeBytes: 3 };
const snap = { kind: "snap-shot", capturedAt: "2026-01-01T00:00:00Z", appName: "App", windowTitle: "w" };
const select = { values: ["a"], selector: "#x" };
const device = {
  deviceId: "d", label: "l", platform: "ios", iosMajorVersion: 18,
  preferences: { liveActivitiesEnabled: true, notificationsEnabled: true, notifyOnApproval: true, notifyOnInput: true, notifyOnCompletion: false, notifyOnFailure: false },
};
const fixtures: Record<string, unknown[]> = {
  OrchestrationV2LimitRecoveryUpdate: [
    { runId: "r", resetAt: "2026-01-01T00:00:00Z", autoResume: true },
    { runId: "r", resetAt: "x", snooze: false },
    { runId: "r", resetAt: "x" },
  ],
  AssetCreateUrlResult: [
    { relativeUrl: "/api/assets/tok.en/file.png", expiresAt: 1, imageDimensions: { width: 1, height: 2 }, fileRevision: "r" },
    { relativeUrl: "/api/assets/../x", expiresAt: 1 },
    { relativeUrl: "/api/assets/t/%2e", expiresAt: 1 },
  ],
  TextGeneratorConfig: [
    { kind: "openai-compatible", baseUrl: "http://localhost:1/v1" },
    { kind: "openai-compatible", baseUrl: "https://u:p@host/v1" },
    { kind: "openai-compatible", baseUrl: "https://host/v1?q=1" },
  ],
  OtlpEndpointCheckInput: [{ signal: "traces", url: "HTTP://x" }, { signal: "traces", url: "ftp://x" }],
  UploadChatImageAttachment: [
    { type: "image", name: "x.png", mimeType: "image/png", sizeBytes: 3, dataUrl: "data:image/png;base64,AAAA" },
    { type: "image", name: "x.png", mimeType: "text/plain", sizeBytes: 3, dataUrl: "d" },
  ],
  McpGatewaySignInStartResult: [{ authorizationUrl: "https://example.com/a?b=1" }, { authorizationUrl: "javascript:1" }],
  RelayDeviceRegistrationRequest: [device, { ...device, platform: "android" }, { ...device, platform: "android", iosMajorVersion: undefined, androidApiLevel: 30 }],
  AttachmentCreateUploadUrlResult: [
    { attachmentId: "a", relativeUrl: "/api/attachments/upload/t.o-k", expiresAt: 5 },
    { attachmentId: "a", relativeUrl: "/api/attachments/upload/..", expiresAt: 5 },
  ],
  ChatImageAttachment: [
    image,
    { ...image, source: snap },
    { ...image, source: { ...snap, accessibility: { format: "flat-text", text: "t" } } },
    { ...image, mimeType: "video/mp4" },
  ],
  PreviewAutomationSelectInput: [select, { values: [] }, { ...select, locator: "text=a" }],
};
fixtures.UploadChatAttachment = fixtures.UploadChatImageAttachment!;
fixtures["rpc:server.checkOtlpEndpoint:payload"] = fixtures.OtlpEndpointCheckInput!;
fixtures["rpc:attachments.createUploadUrl:success"] = fixtures.AttachmentCreateUploadUrlResult!;
fixtures["rpc:assets.createUrl:success"] = fixtures.AssetCreateUrlResult!;
fixtures["rpc:mcpGateway.signIn.start:success"] = fixtures.McpGatewaySignInStartResult!;

const [captured, out] = process.argv.slice(2) as [string, string];
const seen = new Set<string>();
for (const line of fs.existsSync(captured) ? fs.readFileSync(captured, "utf8").split("\n") : []) {
  if (!line || seen.has(line)) continue;
  seen.add(line);
  const [name, json] = line.split("\t") as [string, string];
  (fixtures[name] ??= []).push(JSON.parse(json));
}
fs.writeFileSync(out, JSON.stringify(fixtures));
