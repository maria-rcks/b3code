// A raw MCP client: every answer kept as the server sent it.
export const token = (spec) => Buffer.from(JSON.stringify(spec)).toString("base64url");

export const post = async (url, body, headers = {}) => {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, headers: response.headers, text: await response.text() };
};

export const rpc = (id, method, params) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

export const INIT = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "rig", version: "1.0.0" },
};

export const open = async (url, bearer, headers = {}) => {
  const auth = { authorization: `Bearer ${bearer}`, ...headers };
  const init = await post(url, rpc(1, "initialize", INIT), auth);
  const session = {
    ...auth,
    "mcp-session-id": init.headers.get("mcp-session-id"),
    "mcp-protocol-version": "2025-06-18",
  };
  await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, session);
  return { init, headers: session };
};

/** The raw text of each element of the `tools` array, so the bytes can be copied exactly. */
export const rawArray = (text, key) => {
  let i = text.indexOf(`"${key}":[`);
  if (i < 0) throw new Error(`no ${key} in ${text.slice(0, 200)}`);
  i += key.length + 4;
  const out = [];
  let depth = 0;
  let start = i;
  let quoted = false;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === "\\") i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "}" || c === "]") {
      if (depth === 0) break;
      if (--depth === 0) out.push(text.slice(start, i + 1));
    }
  }
  return out;
};
