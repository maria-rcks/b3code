// node raw.mjs http://127.0.0.1:PORT ACCESS_TOKEN '<frame json>' ... prints every frame the server sends.
const [origin, token, ...msgs] = process.argv.slice(2);
const t = await (await fetch(`${origin}/api/auth/websocket-ticket`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).json();
const ws = new WebSocket(`${origin.replace("http","ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(t.ticket)}`);
ws.onmessage = (e) => console.log("<", String(e.data).slice(0, Number(process.env.WIDTH ?? 700)));
ws.onclose = (e) => console.log("closed", e.code, e.reason);
ws.onopen = async () => { for (const m of msgs) { console.log(">", m); ws.send(m); await new Promise(r => setTimeout(r, 250)); } setTimeout(() => process.exit(0), 700); };
