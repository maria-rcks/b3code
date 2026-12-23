// The preview, device and html tools on both servers over the same scripted browser: what the tool
// answers and what the browser was asked must be the same bytes.
//   automation.mjs <ts url> <ts control url> <blood url> <blood control url>
import { open, post, rpc, token } from "./client.mjs";

const [tsUrl, tsCtl, bloodUrl, bloodCtl] = process.argv.slice(2);
const sides = [{ url: tsUrl, ctl: tsCtl }, { url: bloodUrl, ctl: bloodCtl }];
const all = ["orchestration", "worktree", "pull-requests", "issues", "preview", "device"];
const live = { thread: "thread-live", subagent: true, capabilities: all };

const status = { available: true, visible: false, tabId: "tab-1", url: "http://localhost:3000/a", title: "A", loading: false };
const ok = (result) => ({ ok: true, result });
const bad = (_tag, message = "the page said so", detail) => ({ ok: false, error: { _tag, message, ...(detail === undefined ? {} : { detail }) } });
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const page = {
  url: "https://example.com/a?b=1", title: "Tïtle 😀", loading: false, visibleText: "hello", accessibilityTree: "- button [ref=e1]",
  consoleEntries: [{ level: "log", text: "x", timestamp: "t" }], networkEntries: [{ url: "u", method: "GET", status: 200, failed: false, timestamp: "t" }],
  actionTimeline: [{ id: "1", action: "click", status: "succeeded", startedAt: "t" }], screenshot: { mimeType: "image/png", data: png, width: 1, height: 1 },
};
const log = (n, text) => Array.from({ length: n }, (_, i) => ({ level: "log", text: `${i} ${text}`, timestamp: "t" }));

/** The device tools over hosts and devices the script makes up. */
function deviceCases() {
  const iphone = { hostId: "local", id: "UDID-1", platform: "ios", name: "iPhone 17 Pro", version: "iOS 26.0", booted: true, physical: false };
  const pixel = { hostId: "local", id: "Pixel_10", platform: "android", name: "Pixel 10", version: "Android 16", booted: false, physical: false };
  const macPhone = { ...iphone, hostId: "mac-mini", id: "MAC-UDID" };
  const host = (id, label, kind, extra = {}) => ({ id, label, kind, platforms: [{ platform: "ios", available: true }], hubInstalled: true, agentDeviceInstalled: true, ...extra });
  const hosts = [host("local", "This machine", "local"), host("mac-mini", "Mac Mini", "ssh")];
  const statuses = { local: { status: "ready" }, "mac-mini": { status: "ready" } };
  const session = (threadId, hostId, deviceId, platform = "ios") => ({ threadId, hostId, deviceId, platform, openedAt: "2026-09-08T00:00:00.000Z" });
  const state = (extra = {}) => ({ hostStatus: "ready", hostStatuses: statuses, hosts, devices: [iphone, macPhone, pixel, { ...pixel, hostId: "mac-mini" }], sessions: [], onboardingCompleted: true, agentAccessEnabled: true, hubBasePath: "/api/device-hub", revision: 1, ...extra });
  const mine = [session("thread-live", "local", "UDID-1"), session("thread-other", "mac-mini", "Pixel_10", "android"), session("thread-live", "mac-mini", "MAC-UDID")];
  const shot = Buffer.alloc(24);
  shot.writeUInt32BE(0x89504e47, 0); shot.writeUInt32BE(0x0d0a1a0a, 4); shot.writeUInt32BE(0x49484452, 12); shot.writeUInt32BE(1206, 16); shot.writeUInt32BE(2622, 20);
  const failed = { ...statuses, local: { status: "failed", detail: "Xcode is missing." } };
  const faults = [
    { _tag: "DeviceHostUnavailableError", hostId: "local", hostLabel: "This machine", reason: "Agent access is disabled." }, { _tag: "DeviceHostUnavailableError", hostId: "local", reason: "Gone." },
    { _tag: "DevicePlatformUnavailableError", hostId: "local", platform: "ios", reason: "No Xcode." }, { _tag: "DeviceNotFoundError", hostId: "local", deviceId: "D" },
    ...["disk_space", "timeout", "launch_failed"].map((reason) => ({ _tag: "DeviceBootError", hostId: "local", deviceId: "D", reason, cause: "c" })), { _tag: "DeviceBootError", hostId: "local", deviceId: "D", reason: "timeout", diagnostics: "line", cause: "c" },
    ...["command_failed", "request_failed", "invalid_payload", "settings_failed", "hub_rejected", "package_manager_missing"].map((reason) => ({ _tag: "DeviceOperationError", operation: "x", reason, cause: "c" })), { _tag: "DeviceOperationError", operation: "x", reason: "command_failed", exitCode: 3, cause: "c" },
    { _tag: "DeviceActionUnavailableError", operation: "x", platform: "android", reason: "unsupported" }, { _tag: "DeviceActionUnavailableError", operation: "x", platform: "android", reason: "helper_missing" },
  ];
  const on = (name, tool, args, devices, caller = live) => [`devices: ${name}`, tool, args, [], caller, devices];
  return [
    on("list", "device_list", {}, { state: state({ sessions: mine }) }),
    on("list one host by its label", "device_list", { hostId: "MAC MINI" }, { state: state({ sessions: mine }) }),
    on("list, unknown host", "device_list", { hostId: "x".repeat(130) }, { state: state() }),
    on("list, two hosts of one name", "device_list", { hostId: "mac mini" }, { state: state({ hosts: [...hosts, host("mini-2", "Mac mini", "ssh")] }) }),
    on("list, many hosts", "device_list", { hostId: "x" }, { state: state({ hosts: Array.from({ length: 13 }, (_, i) => host(`h${i}`, `Host ${i} ${"😀".repeat(40)}`, "ssh")) }) }),
    on("open the booted phone", "device_open", { platform: "ios" }, { state: state() }),
    on("open without saying which", "device_open", {}, { state: state() }),
    on("open the only platform", "device_open", {}, { state: state({ devices: [pixel, { ...pixel, id: "Pixel_11", booted: true }] }) }),
    on("open by id on another host", "device_open", { deviceId: "MAC-UDID" }, { state: state() }),
    on("open an id two hosts have", "device_open", { deviceId: "Pixel_10" }, { state: state() }),
    on("open an id on the wrong host", "device_open", { deviceId: "MAC-UDID", hostId: "local" }, { state: state() }),
    on("open an unknown id", "device_open", { deviceId: "nope" }, { state: state() }),
    on("open an unknown id, hosts failed", "device_open", { deviceId: "nope" }, { state: state({ hostStatuses: failed }) }),
    on("open an unknown id on a failed host", "device_open", { deviceId: "nope", hostId: "local" }, { state: state({ hostStatuses: failed }) }),
    on("open where there is nothing", "device_open", {}, { state: state({ devices: [] }) }),
    on("open where there is no android", "device_open", { platform: "android" }, { state: state({ devices: [iphone] }) }),
    on("open where the host failed", "device_open", { platform: "android" }, { state: state({ devices: [], hostStatuses: failed }) }),
    on("open an id that changes on boot", "device_open", { deviceId: "Pixel_10", hostId: "mac-mini" }, { state: state({ devices: [pixel, { ...pixel, hostId: "mac-mini" }, { ...pixel, hostId: "mac-mini", id: "emulator-5554", booted: true }] }), booted: "emulator-5554" }),
    on("open with a launcher that needs quoting", "device_open", { deviceId: "UDID-1" }, { state: state(), launcher: "/Users/a b/it's/agent-device", target: { agentDeviceId: "SIM-UDID", session: "s", args: ["--config", "/h.json"] } }),
    on("open a device the session picks", "device_open", { deviceId: "UDID-1" }, { state: state(), target: { agentDeviceId: null, session: "s", args: [] } }),
    on("open held by others", "device_open", { deviceId: "UDID-1" }, { state: state(), claims: ["thread-idle", "thread-deleted", "thread-running", "thread-waking"].map((t) => session(t, "local", "UDID-1")) }),
    on("open held by one", "device_open", { deviceId: "UDID-1" }, { state: state(), claims: [session("thread-waking", "local", "UDID-1")] }),
    on("open held by nobody still there", "device_open", { deviceId: "UDID-1" }, { state: state(), claims: [session("thread-idle", "local", "UDID-1")] }),
    on("open while it closes", "device_open", { deviceId: "UDID-1" }, { state: state(), closed: true }),
    on("open without agent access", "device_open", { deviceId: "UDID-1" }, { state: state(), ready: false }),
    ...[["eas", false, {}], ["simlock", false, {}], ["simlock", true, {}], ["simlock", false, { installDirectory: "/lease" }]].map(([kind, physical, target], i) =>
      on(`open on ${kind} ${i}`, "device_open", { deviceId: "C" }, { state: state({ hosts: [...hosts, host("cloud", "Cloud", kind)], devices: [{ ...pixel, hostId: "cloud", id: "C", physical }] }), target: { agentDeviceId: null, session: "s", args: [], ...target } })),
    ...faults.flatMap((fault, i) => [
      on(`list fails ${i}`, "device_list", {}, { state: state(), faults: { list: fault } }),
      on(`readiness fails ${i}`, "device_open", { deviceId: "UDID-1" }, { state: state(), faults: { readiness: fault } }),
      on(`open fails ${i}`, "device_open", { deviceId: "UDID-1" }, { state: state(), faults: { open: fault } }),
      on(`screenshot fails ${i}`, "device_screenshot", {}, { state: state({ sessions: mine }), faults: { screenshot: fault } }),
      on(`close fails ${i}`, "device_close", {}, { state: state({ sessions: mine }), faults: { close: fault } }),
    ]),
    on("target fails", "device_open", { deviceId: "UDID-1" }, { state: state(), faults: { target: faults[0] } }),
    on("screenshot of the last one opened", "device_screenshot", {}, { state: state({ sessions: mine }), png: shot.toString("base64") }),
    on("screenshot by host label", "device_screenshot", { hostId: "this MACHINE" }, { state: state({ sessions: mine }), png: shot.toString("base64") }),
    on("screenshot by id", "device_screenshot", { deviceId: "MAC-UDID" }, { state: state({ sessions: mine }), png: Buffer.from("no png, but long enough to look at").toString("base64") }),
    on("screenshot of another thread's", "device_screenshot", { deviceId: "Pixel_10" }, { state: state({ sessions: mine }) }),
    on("screenshot on the wrong host", "device_screenshot", { deviceId: "MAC-UDID", hostId: "local" }, { state: state({ sessions: mine }) }),
    on("close all", "device_close", {}, { state: state({ sessions: mine }) }),
    on("close by id, on its host", "device_close", { deviceId: "MAC-UDID", shutdown: true }, { state: state({ sessions: mine }) }),
    on("close one that is not open", "device_close", { deviceId: "zzz", hostId: "Mac Mini", shutdown: false }, { state: state({ sessions: mine }) }),
    on("close on the wrong host", "device_close", { deviceId: "MAC-UDID", hostId: "local" }, { state: state({ sessions: mine }) }),
  ];
}

// [name, tool, arguments, the browser's answers, caller, the device service]
const cases = [
  ["status", "preview_status", {}, [ok(status)]],
  ["status without a tab", "preview_status", {}, [ok({ ...status, tabId: null, url: null, title: null })]],
  ["status with everything", "preview_status", { tabId: " tab-1 " }, [ok({ ...status, extra: 1, notVisibleReason: "r", loadError: { url: "u", code: -2, description: "d", x: 1 }, control: { owner: "agent", ownedByCaller: true, generation: 3 }, dialog: null, viewportSetting: { _tag: "fill" }, viewport: { width: 800, height: 600 }, fileChooser: { multiple: false, accept: "" }, downloads: [{ fileName: "f", path: "/p", sizeBytes: 1, url: "u", completedAt: "c" }], tabs: [{ tabId: "tab-1", url: null, owner: "human" }], profiles: [{ id: "default", name: "D" }], defaultProfileId: "default" })]],
  ["status that breaks its schema", "preview_status", {}, [ok({ available: true })]],
  ["status with null for a tab", "preview_status", { tabId: null }, [ok(status)]],
  ["open", "preview_open", { url: "http://localhost:3000" }, [ok(status)]],
  ["open in the background", "preview_open", { show: false, profileId: "p" }, [ok(status)]],
  ["open a dev server", "preview_open", { url: "http://localhost:3000", target: { kind: "environment-port", port: 3000, path: "/x", protocol: null }, open: false, reuseExistingTab: false }, [ok(status), ok(status)]],
  ["open without a tab in the end", "preview_open", { target: { kind: "environment-port", port: 3000 } }, [ok({ ...status, tabId: null })]],
  ["open two ways", "preview_open", { tabId: "a", reuseExistingTab: false }, []],
  ["navigate", "preview_navigate", { url: "https://a.test", timeoutMs: 900 }, [ok(status)]],
  ["navigate to a target", "preview_navigate", { tabId: "t", target: { kind: "url", url: "https://a.test" }, readiness: "none" }, [ok(status)]],
  ["resize", "preview_resize", { mode: "freeform", width: 800, height: 600 }, [ok({ tabId: "tab-1", setting: { _tag: "freeform", width: 800, height: 600 } }), ok(status)]],
  ["resize to too much", "preview_resize", { mode: "fill" }, [ok({ tabId: "tab-1", setting: { _tag: "freeform", width: 3840, height: 3840 } }), ok(status)]],
  ["appearance", "preview_set_appearance", { colorScheme: "dark" }, [ok({ tabId: "tab-1", colorScheme: "dark" }), ok({ ...status, url: "about:blank" })]],
  ["dialog", "preview_dialog", { accept: true, promptText: "p" }, [ok(status), ok(status)]],
  ["click", "preview_act", { action: "click", locator: "aria-ref=e1", button: "right", clickCount: 2 }, [ok({}), ok(status)]],
  ["click by place", "preview_act", { action: "click", x: 1.5, y: 2 }, [ok(null), bad("PreviewAutomationTimeoutError")]],
  ["type", "preview_act", { action: "type", text: "  é ", selector: "#a", clear: true, timeoutMs: 1000 }, [ok({}), ok(status)]],
  ["press", "preview_act", { action: "press", key: "Enter", modifiers: ["Shift"] }, [ok({}), ok(status)]],
  ["scroll", "preview_act", { action: "scroll", deltaY: -10 }, [ok({}), ok(status)]],
  ["select", "preview_act", { action: "select", selector: "s", values: ["b"] }, [ok({ selected: ["b"], more: 1 }), ok(status)]],
  ["drag", "preview_act", { action: "drag", source: "a", target: "b" }, [ok({}), ok(status)]],
  ["upload", "preview_act", { action: "upload", paths: ["/a"] }, [ok({}), ok(status)]],
  ["hover ignoring text", "preview_act", { action: "hover", selector: "a", text: "x" }, [ok({}), ok(status)]],
  ...[{ action: "click" }, { action: "click", x: 1 }, { action: "click", selector: "a", locator: "b" }, { action: "click", selector: "a", clickCount: 9 }, { action: "click", selector: "a", timeoutMs: 0 }, { action: "click", selector: "a", timeoutMs: 60001 }, { action: "click", selector: "a", modifiers: ["Alt"] }, { action: "type" }, { action: "type", text: "a", selector: "a", locator: "b" }, { action: "select", values: ["a"] }, { action: "select", selector: "a" }, { action: "drag", source: "a" }, { action: "upload", paths: [""] }, { action: "press" }, { action: "press", key: " a" }, { action: "scroll" }, { action: "hover" }, { action: "press", key: "a", modifiers: ["No"] }, { action: "fly" }, {}]
    .map((args) => [`act refused ${JSON.stringify(args)}`, "preview_act", args, []]),
  ["evaluate", "preview_evaluate", { expression: "1" }, [ok([1, null, "a"]), ok(status)]],
  ["evaluate to nothing", "preview_evaluate", { expression: "1", awaitPromise: false }, [{ ok: true }, ok({ ...status, url: null })]],
  ["evaluate to something with a tab", "preview_evaluate", { expression: "1" }, [ok({ tabId: "not-this" }), ok(status)]],
  ["wait", "preview_wait_for", { text: "x", timeoutMs: 700 }, [ok({}), ok(status)]],
  ["recording started", "preview_recording_start", {}, [ok({ tabId: "tab-1", recording: true, startedAt: null }), ok(status)]],
  ["recording that stayed on the desktop", "preview_recording_stop", {}, [ok({ id: "r", tabId: "tab-1", path: "/p", mimeType: "video/webm", sizeBytes: 1, createdAt: "c" }), ok(status)]],
  ["recording that is not one", "preview_recording_stop", { tabId: "tab-1" }, [ok({}), ok(status)]],
  ["recording never uploaded", "preview_recording_stop", {}, [ok({ id: "r", tabId: "tab-1", path: "/p", mimeType: "video/webm", sizeBytes: 1, createdAt: "c", uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000000-webm" }), ok(status)]],
  ["snapshot", "preview_snapshot", {}, [ok(page)]],
  ["snapshot without arguments", "preview_snapshot", undefined, [ok({ ...page, screenshot: { width: 1, height: 1 } })]],
  ["snapshot with its image", "preview_snapshot", { includeImage: true, tabId: "t" }, [ok(page)]],
  ["snapshot lacking pixels", "preview_snapshot", { includeImage: true }, [ok({ ...page, screenshot: { width: 1, height: 1 } })]],
  ["snapshot saved", "preview_snapshot", { save: true }, [ok({ ...page, fullScreenshot: { data: png, width: 2, height: 2 } })]],
  ["snapshot saved and shown", "preview_snapshot", { save: true, includeImage: true }, [ok(page)]],
  ["snapshot with a tree that is no text", "preview_snapshot", {}, [ok({ ...page, accessibilityTree: { role: "x" } })]],
  ["snapshot with a null tree", "preview_snapshot", {}, [ok({ ...page, accessibilityTree: null })]],
  ["snapshot with much text", "preview_snapshot", {}, [ok({ ...page, visibleText: "é".repeat(9000), accessibilityTree: "😀 tree ".repeat(5000) })]],
  ["snapshot with long logs", "preview_snapshot", {}, [ok({ ...page, consoleEntries: log(60, "x".repeat(700)), networkEntries: Array.from({ length: 45 }, (_, i) => ({ ...page.networkEntries[0], url: `u${i}` })), actionTimeline: Array.from({ length: 41 }, (_, i) => ({ ...page.actionTimeline[0], id: `${i}` })) })]],
  ["snapshot with everything long", "preview_snapshot", {}, [ok({ ...page, url: `https://a.test/${"u".repeat(3000)}`, title: "😀".repeat(1500), visibleText: "\"".repeat(30000), accessibilityTree: "\n".repeat(30000), consoleEntries: log(40, "\u0001".repeat(490)) })]],
  ["snapshot that fails", "preview_snapshot", {}, [bad("PreviewAutomationTimeoutError", "m", { timeoutMs: 9000, pendingStages: ["frames"] })]],
  ["snapshot with a bad argument", "preview_snapshot", { save: 1 }, []],
  ["the answer is not one", "preview_status", {}, [{ ok: false }]],
  ...["PreviewAutomationNoAvailableHostError", "PreviewAutomationUnsupportedClientError", "PreviewAutomationTabNotFoundError", "PreviewAutomationTimeoutError", "PreviewAutomationControlInterruptedError", "PreviewAutomationExecutionError", "PreviewAutomationInvalidSelectorError", "PreviewAutomationTargetNotEditableError", "PreviewAutomationResultTooLargeError", "PreviewAutomationUnavailableError", "PreviewAutomationRecordingTooLargeError", "PreviewAutomationRecordingDeadlineExpiredError", "PreviewAutomationRecordingTransferError", "PreviewAutomationRecordingDesktopUpdateRequiredError", "SomethingNew"]
    .flatMap((tag) => [
      [`${tag}`, "preview_act", { action: "click", selector: "#a😀" }, [bad(tag)]],
      [`${tag} with a tab`, "preview_wait_for", { tabId: "tab-9", locator: "x" }, [bad(tag, "m".repeat(600))]],
    ]),
  ...["agentMismatch", "unclaimedTab", "humanControl", "tabRequired", "closed", "interrupted", "dialogPending", "tabLimit", "other", 5]
    .map((reason) => [`control ${reason}`, "preview_evaluate", { expression: "1" }, [bad("PreviewAutomationControlInterruptedError", "m", reason)]]),
  ["timeout with stages", "preview_wait_for", { text: "x", timeoutMs: 800 }, [bad("PreviewAutomationTimeoutError", "m", { timeoutMs: 500, pendingStages: ["frames", "screenshot"], reason: "No element 😀" })]],
  ["timeout with an odd detail", "preview_wait_for", { text: "x", timeoutMs: 800 }, [bad("PreviewAutomationTimeoutError", "m", { timeoutMs: 1.5, pendingStages: ["nope"] })]],
  ["stale ref", "preview_act", { action: "click", locator: "aria-ref=e1" }, [bad("PreviewAutomationInvalidSelectorError", "m", { staleRef: true })]],
  ["not editable, focused", "preview_act", { action: "type", text: "a" }, [bad("PreviewAutomationTargetNotEditableError", "m", { selectorKind: "focused-element" })]],
  ["not editable, its own length", "preview_act", { action: "type", text: "a", selector: "b" }, [bad("PreviewAutomationTargetNotEditableError", "m", { selectorKind: "locator", selectorLength: 7 })]],
  ["too large, by how much", "preview_evaluate", { expression: "1" }, [bad("PreviewAutomationResultTooLargeError", "m", { maximumBytes: 65536 })]],
  ["nobody answers", "preview_wait_for", { text: "x", timeoutMs: 60 }, [{ silent: true }]],
  // Callers that may not.
  ["no capability", "preview_status", {}, [], { ...live, capabilities: ["orchestration"] }],
  ["no capability, image", "preview_snapshot", {}, [], { ...live, capabilities: ["orchestration"] }],
  ["a thread that is gone", "preview_navigate", { url: "https://a.test" }, [], { ...live, thread: "thread-missing" }],
  ["a thread that is gone may look", "preview_status", {}, [ok(status)], { ...live, thread: "thread-missing" }],
  // Device support is off.
  ...["device_list", "device_open", "device_screenshot", "device_close"].flatMap((tool) => [
    [`${tool}`, tool, {}, []],
    [`${tool} on a host`, tool, { hostId: "this machine", ...(tool === "device_list" ? {} : { deviceId: "D" }) }, []],
    [`${tool} on no host`, tool, { hostId: "nope" }, []],
    [`${tool} not allowed`, tool, {}, [], { ...live, capabilities: ["orchestration"] }],
    [`${tool} from a thread that is gone`, tool, {}, [], { ...live, thread: "thread-missing" }],
  ]),
  ...deviceCases(),
  // What the html tools refuse before they render.
  ...["html_render", "html_preview"].flatMap((tool) => {
    const named = tool === "html_render" ? { title: "T", height: 100 } : {};
    const supervised = { ...live, thread: "thread-supervised" };
    return [
      [`${tool} of nothing`, tool, named, []],
      [`${tool} of both`, tool, { ...named, html: "<p>", path: "/a.html" }, []],
      [`${tool} of a file, supervised`, tool, { ...named, path: "/a.html" }, [], supervised],
      [`${tool} of both, supervised`, tool, { ...named, html: "<p>", path: "/a.html" }, [], supervised],
      [`${tool} from a thread that is gone`, tool, { ...named, html: "<p>" }, [], { ...live, thread: "thread-missing" }],
    ];
  }),
];

// Paths and names made up on each side.
const settle = (text) => text
  .replace(/[^"\\ ]*\/browser-artifacts\/browser-screenshot-([a-z0-9-]+)-[a-z0-9]+-[0-9a-f]{8}\.png/g, "<artifacts>/$1.png");
const script = (ctl, body) => fetch(ctl, { method: "POST", body: JSON.stringify(body) }).then((r) => r.text());

let same = 0;
const kinds = {};
const differ = [];
for (const client of ["server-browser", "desktop-1"]) {
  for (const [name, tool, args, answers, caller = live, devices] of cases) {
    // The device tools never meet the browser.
    if (client !== "server-browser" && tool.startsWith("device_")) continue;
    const seen = await Promise.all(sides.map(async ({ url, ctl }) => {
      // A fresh connection each time, so no case inherits another's tab.
      await script(ctl, { client, answers, devices });
      const { headers } = await open(url, token(caller));
      const r = await post(url, rpc(7, "tools/call", { name: tool, ...(args === undefined ? {} : { arguments: args }) }), headers);
      const asked = JSON.parse(await (await fetch(ctl)).text()).map((q) => JSON.stringify(q, Object.keys(q).sort().concat(...collect(q.input), ...collect(q.value), "did", "value")));
      return `${r.status} ${settle(r.text.trim())}\n${asked.join("\n")}`;
    }));
    if (process.env.PRINT) console.log(`${client}: ${name}\n  ${seen[1].slice(0, Number(process.env.PRINT))}`);
    const kind = seen[1].includes("internal server error") || seen[1].includes('"message":"Internal error"') ? "internal" : seen[1].includes('"isError":true') ? "failure" : seen[1].includes('"error":{') ? "refused" : "success";
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    if (seen[0] === seen[1]) same++;
    else differ.push([`${client}: ${name}`, ...seen]);
  }
}
function collect(v) { return v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...collect(x)]).sort() : []; }

for (const [name, ts, blood] of differ.slice(0, Number(process.env.SHOW ?? 12))) console.log(`${name}\n  ts    ${ts.slice(0, 900)}\n  blood ${blood.slice(0, 900)}`);
console.log(`automation: ${same} the same, ${differ.length} different (${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ")})`);
process.exit(differ.length === 0 ? 0 : 1);
