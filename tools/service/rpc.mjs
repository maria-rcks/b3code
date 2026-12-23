// A client of a running server: pairs with `code` and calls methods over the WebSocket.
export const connect = async (origin, code) => {
  const token = await (await fetch(`${origin}/oauth/token`, { method: "POST", body: new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:token-exchange", subject_token: code,
    subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
    requested_token_type: "urn:ietf:params:oauth:token-type:access_token" }) })).json();
  const ticket = await (await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: `Bearer ${token.access_token}` } })).json();
  const ws = new WebSocket(`${origin.replace("http", "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket.ticket)}`);
  await new Promise((r, fail) => { ws.onopen = r; ws.onerror = () => fail(new Error(`could not connect: ${JSON.stringify(token)} ${JSON.stringify(ticket)}`)); });
  let id = 0;
  return { close: () => ws.close(), call: (tag, payload) => new Promise((resolve) => {
    const mine = String(++id);
    ws.addEventListener("message", (e) => { for (const m of [JSON.parse(e.data)].flat()) if (m._tag === "Exit" && m.requestId === mine) resolve(m.exit); });
    ws.send(JSON.stringify({ _tag: "Request", id: mine, tag, payload, headers: [] }));
  }) };
};
