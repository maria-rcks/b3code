// The automation script, in order. Each step's answer is compared between the two servers.
import * as fs from "node:fs";

export const steps = (pages) => {
  const list = [];
  const step = (name, run, setup = false) => list.push({ name, run, setup });
  const op = (name, operation, input, options) => step(name, ({ call }) => call(operation, input, options));
  // A step, then what the page says happened.
  const then = (name, operation, input, options) => {
    op(name, operation, input, options);
    step(`${name} -> page`, ({ call }) => call("evaluate", { expression: "document.getElementById('out').textContent" }));
  };

  op("status before open", "status", {});
  op("act without a tab", "click", { locator: "button" });
  step("open", ({ call }) => call("open", { url: pages.origin + "/" }, { timeoutMs: 120000 }), true);
  op("wait for load", "waitFor", { text: "Automation page" });
  op("status", "status", {});
  op("snapshot", "snapshot", {});
  op("snapshot without pixels", "snapshot", { pixelsRequired: false });
  op("evaluate value", "evaluate", { expression: "({ a: 1, b: 'two', c: [true, null] })" });
  op("evaluate undefined", "evaluate", { expression: "void 0" });
  op("evaluate function result", "evaluate", { expression: "document.body" });
  op("evaluate await", "evaluate", { expression: "await Promise.resolve(7)" });
  op("evaluate throws", "evaluate", { expression: "(() => { throw new TypeError('boom') })()" });
  op("evaluate syntax error", "evaluate", { expression: "(" });
  op("evaluate too large", "evaluate", { expression: "'x'.repeat(70000)" });
  op("evaluate never returns", "evaluate", { expression: "new Promise(() => {})" }, { timeoutMs: 1500 });
  then("click by text", "click", { locator: "text=Send" });
  then("type into name", "type", { locator: "#name", text: "Maria Ünicode 🚀", clear: true });
  op("type value", "evaluate", { expression: "document.getElementById('name').value" });
  op("type appends", "type", { locator: "#name", text: "!" });
  op("type appended value", "evaluate", { expression: "document.getElementById('name').value" });
  op("type multiline", "type", { locator: "#notes", text: "one\ntwo\n\nthree" });
  op("type multiline value", "evaluate", { expression: "document.getElementById('notes').value" });
  op("type date", "type", { locator: "#date", text: "2026-01-31", clear: true });
  op("type date value", "evaluate", { expression: "document.getElementById('date').value" });
  op("type contenteditable", "type", { locator: "role=textbox[name='Editor']", text: "typed", clear: true });
  op("contenteditable value", "evaluate", { expression: "document.getElementById('editor').textContent" });
  op("type focused element", "type", { text: "+focused" });
  op("focused value", "evaluate", { expression: "document.getElementById('editor').textContent" });
  op("type into a button", "type", { locator: "text=Send", text: "x" });
  then("click by role", "click", { locator: "role=button[name='Send']" });
  then("click coordinates", "click", { x: 30, y: 30 });
  then("click selector", "click", { selector: "#later" });
  op("wait for appearing element", "waitFor", { locator: "text=Appeared", timeoutMs: 5000 });
  op("wait times out", "waitFor", { text: "never there", timeoutMs: 700 });
  op("wait url", "waitFor", { urlIncludes: "127.0.0.1", timeoutMs: 700 });
  op("click ambiguous", "click", { locator: "text=Row", timeoutMs: 2000 });
  op("click missing", "click", { locator: "#nothing", timeoutMs: 1200 });
  op("click hidden", "click", { locator: "#hidden", timeoutMs: 1200 });
  op("click disabled", "click", { locator: "text=Never", timeoutMs: 1200 });
  op("click covered", "click", { locator: "text=Covered", timeoutMs: 1500 });
  op("click bad selector", "click", { locator: "div[[[", timeoutMs: 1200 });
  op("click unknown engine", "click", { locator: "nope=x", timeoutMs: 1200 });
  op("click stale ref", "click", { locator: "aria-ref=t3-deadbeef-1-e2" });
  step("click by ref", async ({ call }) => {
    const snapshot = await call("snapshot", { pixelsRequired: false });
    const ref = /button "Shadow button" \[ref=([^\]]+)\]/.exec(snapshot.result?.accessibilityTree ?? "")?.[1];
    const clicked = await call("click", { locator: `aria-ref=${ref}` });
    const page = await call("evaluate", { expression: "document.getElementById('out').textContent" });
    return { found: ref !== undefined, clicked, page: page.result };
  });
  step("click ref inside cross-origin frame", async ({ call }) => {
    const snapshot = await call("snapshot", { pixelsRequired: false });
    const refs = [...(snapshot.result?.accessibilityTree ?? "").matchAll(/button "Frame button" \[ref=([^\]]+)\]/g)].map((m) => m[1]);
    const clicked = [];
    for (const ref of refs) clicked.push(await call("click", { locator: `aria-ref=${ref}` }));
    const after = await call("snapshot", { pixelsRequired: false });
    return { frames: refs.length, clicked, tree: after.result?.accessibilityTree };
  });
  op("click through a frame locator", "click", { locator: "iframe[title='same frame'] >> internal:control=enter-frame >> text=frame clicked" });
  then("hover", "hover", { locator: "#hover" });
  then("drag and drop", "drag", { source: "#drag", target: "#drop" });
  step("select by label", ({ call }) => call("select", { locator: "#color", values: ["Blue"] }));
  op("selected value", "evaluate", { expression: "document.getElementById('color').value" });
  op("select by value", "select", { locator: "#color", values: ["g"] });
  op("select missing option", "select", { locator: "#color", values: ["Purple"], timeoutMs: 1200 });
  op("select on a non-select", "select", { locator: "#name", values: ["a"] });
  then("press shortcut", "press", { key: "a", modifiers: ["Control", "Shift"] });
  step("press focused key", async ({ call }) => {
    await call("click", { locator: "#keys" });
    await call("press", { key: "ArrowDown" });
    return call("evaluate", { expression: "document.getElementById('out').textContent" });
  });
  op("press unknown key", "press", { key: "Nope" });
  op("scroll to the top", "evaluate", { expression: "new Promise((done) => setTimeout(() => { scrollTo(0, 0); done(0); }, 400))" });
  op("scroll page", "scroll", { deltaY: 300 });
  op("page scroll position", "evaluate", { expression: "scrollY" });
  op("scroll element", "scroll", { locator: "#scroller", deltaY: 100 });
  op("element scroll position", "evaluate", { expression: "document.getElementById('scroller').scrollTop" });
  then("click below the fold", "click", { locator: "text=Bottom button" });
  step("upload by locator", async ({ call, out }) => {
    fs.writeFileSync(`${out}/upload.txt`, "upload body");
    const sent = await call("upload", { locator: "#file", paths: [`${out}/upload.txt`] });
    const page = await call("evaluate", { expression: "document.getElementById('out').textContent" });
    return { sent, page: page.result };
  });
  op("upload relative path", "upload", { locator: "#file", paths: ["a.txt"] });
  op("upload missing file", "upload", { locator: "#file", paths: ["/nonexistent/a.txt"] });
  op("upload without a picker", "upload", { paths: [] });
  step("upload through the picker", async ({ call, out }) => {
    const clicked = await call("click", { locator: "#file" });
    await call("waitFor", { text: "Upload", timeoutMs: 500 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const status = await call("status", {});
    const sent = await call("upload", { paths: [`${out}/upload.txt`] });
    return { clicked, chooser: status.result?.fileChooser, sent };
  });

  for (const [button, accept, extra] of [
    ["Alert", true, {}],
    ["Confirm", false, {}],
    ["Confirm", true, {}],
    ["Prompt", true, { promptText: "maria" }],
    ["Prompt", false, {}],
    ["Prompt", true, {}],
  ]) {
    const name = `${button} ${accept ? "accept" : "dismiss"} ${extra.promptText ?? ""}`;
    op(`${name}: click`, "click", { locator: `role=button[name='${button}']` });
    op(`${name}: status`, "status", {});
    op(`${name}: blocked action`, "evaluate", { expression: "1" });
    op(`${name}: blocked read`, "snapshot", {});
    then(`${name}: answer`, "dialog", { accept, ...extra });
  }
  op("dialog without one", "dialog", { accept: true });

  op("resize preset", "resize", { mode: "preset", preset: "iphone-12-pro" });
  op("viewport after preset", "evaluate", { expression: "[innerWidth, innerHeight, devicePixelRatio]" });
  op("snapshot narrow", "snapshot", {});
  op("resize landscape", "resize", { mode: "preset", preset: "iphone-se", orientation: "landscape" });
  op("resize freeform", "resize", { mode: "freeform", width: 900, height: 700 });
  op("viewport after freeform", "evaluate", { expression: "[innerWidth, innerHeight]" });
  op("resize fill", "resize", { mode: "fill" });
  op("viewport after fill", "evaluate", { expression: "[innerWidth, innerHeight]" });
  op("color scheme dark", "setColorScheme", { colorScheme: "dark" });
  op("dark media", "evaluate", { expression: "matchMedia('(prefers-color-scheme: dark)').matches" });
  op("color scheme system", "setColorScheme", { colorScheme: "system" });
  op("user agent", "evaluate", { expression: "[navigator.userAgent, navigator.webdriver, navigator.userAgentData?.brands.map(b => b.brand + ' ' + b.version)]" });
  op("full screenshot", "snapshot", { fullScreenshot: true });

  op("navigate", "navigate", { url: pages.origin + "/second" });
  op("navigate redirect", "navigate", { url: pages.origin + "/redirect" });
  op("navigate target", "navigate", { target: { kind: "environment-port", port: pages.port, path: "/second?x=1#y" } });
  op("navigate same document", "navigate", { url: pages.origin + "/second?x=1#z" });
  op("navigate 404", "navigate", { url: pages.origin + "/nope" });
  op("navigate refused", "navigate", { url: "http://127.0.0.1:1/" });
  step("status after failure", async ({ call }) => {
    // The error page commits a moment after the navigation fails.
    await new Promise((resolve) => setTimeout(resolve, 500));
    return call("status", {});
  });
  op("snapshot after failure", "snapshot", { pixelsRequired: false });
  op("navigate unresolvable", "navigate", { url: "http://does-not-exist.invalid/" });
  op("navigate bad url", "navigate", { url: "file:///etc/passwd" });
  op("navigate timeout", "navigate", { url: pages.origin + "/stall", timeoutMs: 1500 });
  op("navigate slow", "navigate", { url: pages.origin + "/slow" });
  op("navigate without waiting", "navigate", { url: pages.origin + "/slow", readiness: "none" });
  op("evaluate after unwaited", "evaluate", { expression: "location.pathname" });
  op("navigate dom ready", "navigate", { url: pages.origin + "/second", readiness: "domContentLoaded" });
  step("title change", async ({ call }) => {
    await call("navigate", { url: pages.origin + "/title" });
    await new Promise((resolve) => setTimeout(resolve, 600));
    return call("status", {});
  });
  step("busy page is stopped", async ({ call }) => {
    await call("navigate", { url: pages.origin + "/busy" });
    const clicked = await call("click", { locator: "text=Spin", timeoutMs: 1500 }, { timeoutMs: 4000 });
    const moved = await call("navigate", { url: pages.origin + "/second" });
    return { clicked: clicked.ok, moved };
  });
  step("leaving a guarded page", async ({ call }) => {
    await call("navigate", { url: pages.origin + "/leave" });
    await call("click", { locator: "text=Arm" });
    const moved = await call("navigate", { url: pages.origin + "/second", timeoutMs: 3000 }, { timeoutMs: 5000 });
    const status = await call("status", {});
    const answered = await call("dialog", { accept: true });
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { moved, dialog: status.result?.dialog, answered, after: (await call("status", {})).result?.url };
  });
  op("http auth prompt", "navigate", { url: pages.origin + "/auth" });
  op("auth status", "status", {});
  op("auth cannot be accepted by agent", "dialog", { accept: true });
  step("auth dismiss", async ({ call }) => {
    const status = await call("status", {});
    return call("dialog", { accept: false, authChallengeId: status.result?.dialog?.authChallengeId });
  });
  step("download", async ({ call }) => {
    await call("navigate", { url: pages.origin + "/" });
    await call("click", { locator: "text=Download report" });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const status = await call("status", {});
    const downloads = status.result?.downloads ?? [];
    return {
      downloads: downloads.map(({ fileName, sizeBytes, url }) => ({ fileName, sizeBytes, url })),
      content: downloads[0] ? fs.readFileSync(downloads[0].path, "utf8") : null,
      mode: downloads[0] ? (fs.statSync(downloads[0].path).mode & 0o777).toString(8) : null,
      url: status.result?.url,
    };
  });
  op("navigate to a download", "navigate", { url: pages.origin + "/file.txt" });
  step("popup", async ({ call }) => {
    await call("navigate", { url: pages.origin + "/" });
    await call("click", { locator: "text=Popup link" });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return call("status", {});
  });
  op("two tabs need a tab id", "evaluate", { expression: "1" });
  step("close the popup", async ({ call }) => {
    const status = await call("status", {});
    const popup = status.result?.tabs?.find((tab) => tab.openerTabId !== undefined);
    return call("close", {}, { tabId: popup?.tabId });
  });
  op("status after close", "status", {});
  step("another agent", async ({ call }) => {
    const main = (await call("status", {})).result.tabId;
    const read = await call("snapshot", { pixelsRequired: false }, { agent: "agent-2", tabId: main });
    const act = await call("evaluate", { expression: "1" }, { agent: "agent-2", tabId: main });
    const status = await call("status", {}, { agent: "agent-2" });
    return { read: read.ok, act, status };
  });
  op("unknown tab", "evaluate", { expression: "1" }, { tabId: "tab_zz" });
  op("unknown tab open", "open", {}, { tabId: "tab_zz" });
  op("unknown profile", "open", { profileId: "Work", reuseExistingTab: false });
  step("incognito tab", async ({ call }) => {
    const opened = await call("open", { url: pages.origin + "/second", profileId: "Incognito", reuseExistingTab: false, open: false });
    await call("close", {}, { tabId: opened.result?.tabId });
    return opened;
  });
  step("default profile keeps storage", async ({ call }) => {
    const first = await call("open", { url: pages.origin + "/second", profileId: "default", reuseExistingTab: false });
    await call("evaluate", { expression: "localStorage.setItem('k', 'kept'), 1" }, { tabId: first.result?.tabId });
    await call("close", {}, { tabId: first.result?.tabId });
    const second = await call("open", { url: pages.origin + "/second", profileId: "default", reuseExistingTab: false });
    const kept = await call("evaluate", { expression: "localStorage.getItem('k')" }, { tabId: second.result?.tabId });
    await call("close", {}, { tabId: second.result?.tabId });
    return { kept };
  });

  op("stop without recording", "recordingStop", {});
  step("recording", async ({ call }) => {
    await call("navigate", { url: pages.origin + "/anim" });
    const started = await call("recordingStart", {});
    const again = await call("recordingStart", {});
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await call("click", { x: 100, y: 200 });
    const snapshot = await call("snapshot", { pixelsRequired: false });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stopped = await call("recordingStop", {}, { timeoutMs: 60000 });
    const artifact = stopped.result ?? {};
    const size = artifact.path ? fs.statSync(artifact.path).size : 0;
    const after = await call("recordingStop", {});
    return {
      started: { ...started, ms: undefined, result: { ...started.result, startedAt: "TIME" } },
      again: again.ok && again.result.startedAt === started.result.startedAt,
      snapshot: snapshot.ok,
      stopped: stopped.ok ? { mimeType: artifact.mimeType, sizeMatches: size === artifact.sizeBytes, nonEmpty: size > 10000, idShape: /^pending-[0-9a-f-]{36}-mp4$/.test(artifact.id), dir: artifact.path?.endsWith(`userdata/attachments/${artifact.id}.mp4`), uploaded: artifact.uploadedAttachmentId === artifact.id, keys: Object.keys(artifact).sort() } : stopped,
      after,
    };
  });
  step("tab limit", async ({ call }) => {
    let last;
    let opened = 0;
    for (let i = 0; i < 10; i++) {
      last = await call("open", { reuseExistingTab: false, open: false }, { agent: "agent-limit" });
      if (!last.ok) break;
      opened++;
    }
    const tabs = (await call("status", {}, { agent: "agent-limit" })).result?.tabs ?? [];
    for (const tab of tabs.filter((tab) => tab.ownedByCaller)) await call("close", {}, { agent: "agent-limit", tabId: tab.tabId });
    return { opened, last };
  });
  step("show to the user", async ({ call }) => call("open", { open: true }, { agent: "agent-1" }), false);
  return list;
};
