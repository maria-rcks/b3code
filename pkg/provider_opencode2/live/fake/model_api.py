"""A fake OpenAI-compatible chat API for the live check. Answers by a word in the last user text.

python3 model_api.py PORT   (serves until killed; logs one line per request)
"""
import http.server, json, re, sys, time


def last_user(messages):
    for m in reversed(messages):
        if m.get("role") == "user":
            c = m.get("content")
            return c if isinstance(c, str) else " ".join(p.get("text", "") for p in c or [])
    return ""


class Api(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_GET(self):
        body = json.dumps({"object": "list", "data": [{"id": "fake-model", "object": "model"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def chunk(self, delta, finish=None, usage=None):
        frame = {"id": "c1", "object": "chat.completion.chunk", "created": 1, "model": "fake-model",
                 "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if usage:
            frame["usage"] = usage
        data = f"data: {json.dumps(frame)}\n\n".encode()
        self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
        self.wfile.flush()

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = request.get("messages", [])
        said = last_user(messages)
        tools = [t["function"]["name"] for t in request.get("tools", []) if "function" in t]
        after_tool = bool(messages) and messages[-1].get("role") == "tool"
        print("POST", self.path, "last:", said[:60].replace("\n", " "), "| tools:", ",".join(tools)[:4000], flush=True)
        # OpenCode 2 offers MCP servers' tools through its `execute` tool.
        found = sorted(set(re.findall(r"t3[_-]code[\w.-]{0,60}", json.dumps(request))))
        if found:
            print("  MCP servers named:", ", ".join(found)[:600], flush=True)
        if after_tool:
            print("  tool result:", json.dumps(messages[-1].get("content"))[:200], flush=True)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        usage = {"prompt_tokens": 100, "completion_tokens": 7, "total_tokens": 107}
        try:
            self.chunk({"role": "assistant", "content": ""})
            if "RUN_TOOL" in said and not after_tool:
                args = json.dumps({"command": "echo LIVE_TOOL", "description": "Say hello"})
                self.chunk({"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "shell", "arguments": args}}]})
                self.chunk({}, "tool_calls", usage)
            elif "RUN_MCP" in said and not after_tool:
                name = re.search(r"t3-code-[0-9a-f]+", json.dumps(request))
                code = f'return await tools["{name.group(0) if name else "none"}"].t3_mcp_servers_read({{}})'
                self.chunk({"tool_calls": [{"index": 0, "id": "call_2", "type": "function", "function": {"name": "execute", "arguments": json.dumps({"code": code})}}]})
                self.chunk({}, "tool_calls", usage)
            elif "SLOW" in said:
                for i in range(200):
                    self.chunk({"content": f"tick{i} "})
                    time.sleep(0.1)
                self.chunk({}, "stop", usage)
            elif "SAY_JSON" in said:
                self.chunk({"content": "Here it is:\n```json\n{\"title\":\"Alpha\"}\n```"})
                self.chunk({}, "stop", usage)
            else:
                for word in ["AL", "PHA", " after tool" if after_tool else " done"]:
                    self.chunk({"content": word})
                    time.sleep(0.02)
                self.chunk({}, "stop", usage)
            self.wfile.write(b"e\r\ndata: [DONE]\n\n\r\n0\r\n\r\n")
        except (BrokenPipeError, ConnectionResetError):
            print("client went away", flush=True)


http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Api).serve_forever()
