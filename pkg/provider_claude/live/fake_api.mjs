// Fake Anthropic Messages API for live/run.sh: a word in the newest prompt picks the script.
import http from "node:http";
import fs from "node:fs";

const [port, log] = process.argv.slice(2);
const sse = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
const usage = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
let n = 0;

const blocksOf = (message) => (typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content);

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      if (!req.url.startsWith("/v1/messages") || req.url.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ input_tokens: 10, data: [] }));
      }
      const b = JSON.parse(body);
      const last = b.messages[b.messages.length - 1];
      const blocks = blocksOf(last);
      const tool = blocks.find((x) => x.type === "tool_result");
      const texts = blocks.filter((x) => x.type === "text" && !x.text.startsWith("<system-reminder>")).map((x) => x.text);
      const words = texts.join(" ");
      const all = JSON.stringify(b.messages);
      fs.appendFileSync(
        log,
        JSON.stringify({
          n: ++n,
          model: b.model,
          messages: b.messages.length,
          tool: !!tool,
          image: blocks.some((x) => x.type === "image"),
          sawAlpha: all.includes("SAY_ALPHA"),
          sawResumed: all.includes("RESUMED_TWO"),
          words: words.slice(-60),
        }) + "\n",
      );
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse(res, "message_start", { message: { id: "msg_" + n, type: "message", role: "assistant", model: b.model, content: [], stop_reason: null, stop_sequence: null, usage } });
      const text = async (parts, delay) => {
        sse(res, "content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        for (const p of parts) {
          if (res.destroyed) return;
          sse(res, "content_block_delta", { index: 0, delta: { type: "text_delta", text: p } });
          await new Promise((r) => setTimeout(r, delay));
        }
        sse(res, "content_block_stop", { index: 0 });
      };
      let stop = "end_turn";
      const call = (id, name, input) => {
        stop = "tool_use";
        sse(res, "content_block_start", { index: 0, content_block: { type: "tool_use", id, name, input: {} } });
        sse(res, "content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
        sse(res, "content_block_stop", { index: 0 });
      };
      if (words.includes("[SUGGESTION MODE:")) await text(["run the tests"], 5);
      // A steer lands beside the running tool's result, wrapped in a reminder.
      else if (words.includes("SAY_STEERED") || (tool && JSON.stringify(last).includes("SAY_STEERED"))) await text(["Steered."], 5);
      else
      // Plan mode wants the plan in the file it names before ExitPlanMode.
      if (tool && String(tool.tool_use_id).startsWith("toolu_planfile_")) call("toolu_plan_" + n, "ExitPlanMode", { plan: "# Plan\n\n1. Do the thing." });
      else if (tool) await text(["Tool ", "finished."], 5);
      else if (words.includes("RUN_LONG")) call("toolu_long_" + n, "Bash", { command: "for i in 1 2 3; do echo line$i; sleep 1; done", description: "Print lines" });
      else if (words.includes("RUN_BACKGROUND")) call("toolu_bg_" + n, "Bash", { command: "sleep 4; echo background-done", description: "Sleep in the background", run_in_background: true });
      else if (words.includes("background-done") || words.includes("<task-notification>")) await text(["The background command finished."], 5);
      else if (words.includes("CALL_WEATHER")) call("toolu_weather_" + n, "mcp__probe_server__show_weather", { city: "Oslo" });
      else if (words.includes("ASK_PROBE")) call("toolu_probe_" + n, "mcp__probe_server__ask_first", {});
      else if (words.includes("RUN_TOOL")) call("toolu_run_" + n, "Bash", { command: "touch approved.txt && echo approved-run", description: "Write a marker" });
      else if (words.includes("ASK_ME"))
        call("toolu_ask_" + n, "AskUserQuestion", {
          questions: [{ header: "Color", question: "Which color?", multiSelect: false, options: [{ label: "Red", description: "warm" }, { label: "Blue", description: "cool" }] }],
        });
      else if (words.includes("MAKE_PLAN")) {
        const file = body.match(/[^\s"\\]+\/\.claude\/plans\/[\w-]+\.md/)?.[0];
        if (file) call("toolu_planfile_" + n, "Write", { file_path: file, content: "# Plan\n\n1. Do the thing." });
        else call("toolu_plan_" + n, "ExitPlanMode", { plan: "# Plan\n\n1. Do the thing." });
      }
      else if (words.includes("SPAWN_AGENT")) call("toolu_agent_" + n, "Agent", { description: "Count words", prompt: "SUBTASK_COUNT the words", subagent_type: "general-purpose", run_in_background: false });
      else if (words.includes("SUBTASK_COUNT")) await text(["The sub-agent counted three words."], 5);
      else if (words.includes("SLOW")) await text(Array.from({ length: 400 }, (_, i) => `tick${i} `), 100);
      else if (words.includes("RESUMED")) await text([all.includes("SAY_ALPHA") ? "I remember SAY_ALPHA." : "no history"], 5);
      else await text(["Alpha ", "beta ", "gamma."], 60);
      if (res.destroyed) return;
      sse(res, "message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 7 } });
      sse(res, "message_stop", {});
      res.end();
    });
  })
  .listen(Number(port), "127.0.0.1", () => console.log("listening"));
