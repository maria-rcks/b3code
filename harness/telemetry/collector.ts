// A fake for everything telemetry talks to: OTLP over HTTP and the analytics ingest. It keeps each
// request whole and answers 200, or what `answer` says.
import * as http from "node:http";
import type { AddressInfo } from "node:net";

export interface Received {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  json?: any;
  at: number;
}

export const collector = async (answer: (r: Received) => number = () => 200) => {
  const received: Received[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks);
      const item: Received = { path: request.url ?? "", headers: request.headers, body, at: Date.now() };
      if (`${request.headers["content-type"]}`.includes("json")) item.json = JSON.parse(body.toString());
      received.push(item);
      const status = answer(item);
      if (status === 0) return void request.socket.destroy();
      response.writeHead(status, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { received, port, url: `http://127.0.0.1:${port}`, close: () => server.close() };
};
