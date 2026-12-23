// Preview tabs, their events and discovered local servers.
import * as http from "node:http";

import type { Group } from "./index.ts";

const volatile = { ignore: ["updatedAt", "createdAt", "serverEpoch", "tabId", "scannedAt"] };

export const previewGroups: Group[] = [
  {
    name: "previewSessions",
    async run(t) {
      const threadId = "harness-preview";
      let tabId = "";
      await t.stream("subscribePreviewEvents", {}, {
        ...volatile,
        until: (event) => event.type === "closed",
        during: async () => {
          const tab = await t.call("preview.open", { threadId, url: "localhost:4321/a b" }, { ...volatile, label: "events" });
          tabId = tab?.tabId ?? "x";
          await t.call("preview.reportStatus", { threadId, tabId, navStatus: { _tag: "LoadFailed", url: "http://localhost:4321/", title: "t", code: -102, description: "refused" }, canGoBack: true, canGoForward: false }, { label: "failed load" });
          await t.call("preview.resize", { threadId, tabId, viewport: { _tag: "freeform", width: 800, height: 600 } }, volatile);
          await t.call("preview.adjust", { threadId, tabId, colorScheme: "dark", hardReload: true }, volatile);
          await t.call("preview.list", { threadId }, volatile);
          await t.call("preview.close", { threadId, tabId });
        },
      });
      await t.call("preview.list", { threadId }, { ...volatile, label: "empty" });
      await t.call("preview.resize", { threadId, tabId: "nope", viewport: { _tag: "fill" } }, { label: "missing" });
      for (const url of ["", "file:///etc/passwd", "http://", "ws://x"])
        await t.call("preview.open", { threadId, url }, { ...volatile, label: `url ${url}`, ignore: [...volatile.ignore, "cause"] });
      await t.call("preview.close", { threadId: "nobody" }, { label: "nothing to close" });
    },
  },
  {
    name: "localServers",
    async run(t) {
      const page = http.createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end("<p>"));
      const api = http.createServer((_request, response) => response.writeHead(200, { "content-type": "application/json" }).end("{}"));
      const port = async (server: http.Server) => {
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        return (server.address() as { port: number }).port;
      };
      const ports = [await port(page), await port(api)];
      const configuredUrls = [...ports.map((p) => `http://localhost:${p}/`), "http://example.com/"];
      await t.stream("subscribeDiscoveredLocalServers", { configuredUrls }, { shape: true, until: (list) => list.servers.length === 1 });
      await t.call("preview.stopLocalServer", { pid: 1, port: ports[0] }, { label: "not ours" });
      page.close();
      api.close();
    },
  },
];
