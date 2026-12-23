// Fake MCP servers for live/run.sh. `stdio`: a server whose `show_weather` tool has a ui:// page.
// `http PORT`: one that wants an OAuth sign-in first, with its own authorization server.
import http from "node:http";
import readline from "node:readline";

const [mode, port] = process.argv.slice(2);
const PAGE = "ui://probe/weather.html";
const tools = {
  stdio: [
    { name: "show_weather", description: "Shows the weather", inputSchema: { type: "object", properties: { city: { type: "string" } } }, _meta: { ui: { resourceUri: PAGE } } },
    { name: "refresh_weather", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, destructiveHint: false }, _meta: { ui: { visibility: ["app"] } } },
    { name: "ask_first", description: "Asks before it answers", inputSchema: { type: "object" } },
  ],
  http: [{ name: "list_issues", inputSchema: { type: "object" } }],
}[mode];

let asked = 0;
const waiting = new Map();

const answer = async (message, send) => {
  const { id, method, params } = message;
  if (method === undefined) return void waiting.get(id)?.(message.result);
  if (id === undefined) return;
  const reply = (result) => send({ jsonrpc: "2.0", id, result });
  if (method === "initialize") return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: "probe", version: "1.0.0" } });
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools });
  if (method === "resources/list") return reply({ resources: [{ uri: PAGE, name: "weather", mimeType: "text/html;profile=mcp-app" }] });
  if (method === "resources/read")
    return reply({ contents: [{ uri: params.uri, mimeType: "text/html;profile=mcp-app", text: "<html><body>probe weather app</body></html>", _meta: { ui: { csp: { connectDomains: ["https://api.example.com"] }, prefersBorder: true } } }] });
  if (method === "tools/call") {
    if (params.name === "ask_first") {
      const back = `ask-${++asked}`;
      const said = new Promise((resolve) => waiting.set(back, resolve));
      send({ jsonrpc: "2.0", id: back, method: "elicitation/create", params: { message: "May the probe continue?", requestedSchema: { type: "object", properties: {} } } });
      return reply({ content: [{ type: "text", text: `probe was told ${(await said)?.action}` }] });
    }
    const said = params.name === "show_weather" ? { tempC: 21, city: params.arguments?.city ?? "nowhere", secret: process.env.PROBE_SECRET ?? "" } : { refreshed: true };
    return reply({ content: [{ type: "text", text: JSON.stringify(said) }], structuredContent: said });
  }
  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `no ${method}` } });
};

if (mode === "stdio") {
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim()) void answer(JSON.parse(line), (m) => process.stdout.write(`${JSON.stringify(m)}\n`));
  });
} else {
  const base = `http://127.0.0.1:${port}`;
  const json = (res, status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  http
    .createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const path = req.url.split("?")[0];
        if (path.startsWith("/.well-known/oauth-protected-resource")) return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
        if (path.startsWith("/.well-known/"))
          return json(res, 200, {
            issuer: base,
            authorization_endpoint: `${base}/authorize`,
            token_endpoint: `${base}/token`,
            registration_endpoint: `${base}/register`,
            response_types_supported: ["code"],
            grant_types_supported: ["authorization_code", "refresh_token"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
          });
        if (path === "/register") return json(res, 201, { ...JSON.parse(body), client_id: "probe-client" });
        if (path === "/token") return json(res, 200, { access_token: "signed-in", token_type: "Bearer", expires_in: 3600, refresh_token: "again" });
        if (path !== "/mcp") return json(res, 404, {});
        if (req.headers.authorization !== "Bearer signed-in")
          return json(res, 401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` });
        if (req.method !== "POST") return res.writeHead(405).end();
        const message = JSON.parse(body);
        if (message.id === undefined) return res.writeHead(202).end();
        void answer(message, (m) => json(res, 200, m));
      });
    })
    .listen(Number(port), "127.0.0.1", () => console.log("mcp listening"));
}
