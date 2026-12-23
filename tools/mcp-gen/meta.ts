// Prints what `tools/list` does not show: each tool's visibility predicate, the access rule its
// handler declares, and its parameter schema compiled to the small form `pkg/mcp/validate.blood`
// reads.
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import { McpSchema } from "effect/ai";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as C from "../mcp/McpInvocationContext.ts";

const predicates = new Map<unknown, string>(
  Object.entries(C)
    .filter(([name]) => /^(hidden|linked)/.test(name))
    .map(([name, fn]) => [fn, name]),
);

// Filters written as functions cannot be read back from the schema, so each is named here by where
// it sits. A new one stops the generator until `validate.blood` implements it.
const RULES: Record<string, string> = {
  "t3_mcp_server_update .name": "reservedName",
  "schedule_task .schedule.runAt": "isoWithOffset",
  "schedule_task .schedule.dedupe.replayKey": "dedupeTemplate",
  "schedule_task .schedule.dedupe.coalesceKey": "dedupeTemplate",
  "request_secret .fields": "uniqueNames",
  "t3_thread_update ": "rename",
  "preview_open ": "openTab",
  "preview_navigate ": "oneDestination",
  "preview_resize ": "resize",
  "preview_wait_for ": "waitCondition",
  "act.click ": "oneTarget",
  "act.hover ": "oneTarget",
  "act.select ": "oneElement",
  "act.upload ": "atMostOneElement",
  "act.type ": "atMostOneElement",
  "act.scroll ": "scroll",
  "Status .viewportSetting": "viewportArea",
  "ResizeResult .setting": "viewportArea",
};

const checksOf = (ast: any, at: string) => {
  const out: Array<Array<unknown>> = [];
  const add = (check: any) => {
    if (check._tag === "FilterGroup") return check.checks.forEach(add);
    const expected: string | undefined = check.annotations?.expected;
    const meta = check.annotations?.representation;
    if (expected === undefined) {
      // `clientRequestId` checks paired surrogates, which UTF-8 text always has.
      if (at.endsWith(".clientRequestId")) return;
      const rule = RULES[at];
      if (rule === undefined) throw new Error(`no rule for the filter at ${at}`);
      return out.push(["!", rule]);
    }
    const kind = meta?.id?.replace("effect/schema/is", "") ?? expected;
    out.push([kind, meta?.payload ?? null, expected]);
  };
  (ast.checks ?? []).forEach(add);
  return out;
};

const expectedOf = (ast: any): string => {
  const annotations = ast.checks ? ast.checks[ast.checks.length - 1].annotations : ast.annotations;
  return annotations?.identifier ?? ast.getExpected(expectedOf);
};

/** `getCandidateTypes`: the runtime types a union member can decode. */
const candidateTypes = (ast: any): Array<string> => {
  switch (ast._tag) {
    case "Null": return ["null"];
    case "Undefined": return ["undefined"];
    case "String": return ["string"];
    case "Number": return ["number"];
    case "Boolean": return ["boolean"];
    case "Arrays": return ["array"];
    case "Objects":
      return ast.propertySignatures.length || ast.indexSignatures.length
        ? ["object"]
        : ["string", "number", "boolean", "object", "array"];
    case "Literal": return [typeof ast.literal];
    case "Union": return Array.from(new Set(ast.types.flatMap(candidateTypes)));
    default: return ["null", "string", "number", "boolean", "object", "array"];
  }
};

/** The node without its wire encoding; a spread would lose the class. */
const decoded = (ast: any) =>
  Object.assign(Object.create(Object.getPrototypeOf(ast)), ast, { encoding: undefined });

const compile = (ast: any, at: string): any => {
  if (ast.encoding) {
    const wire = ast.encoding[ast.encoding.length - 1].to;
    // A string that holds JSON for the value.
    if (wire.annotations?.expected === "a string that will be decoded as JSON")
      return ["j", compile(decoded(ast), at)];
    if (wire._tag === "Null" && ast._tag === "Undefined") return ["z"];
    if (ast._tag === "String") return ["s", 1, checksOf(ast, at)];
    if (ast._tag === "Unknown") return ["?"];
    // `clampedPositiveInt` is the one number that decodes to another.
    if (ast._tag === "Number" && wire._tag === "Number") return ["n", checksOf(ast, at), "clamp"];
    // Records of provider options may stand in for the array of selections.
    if (ast._tag === "Arrays" && wire._tag === "Objects")
      return ["t", ["o", [], ["?"], []], compile(decoded(ast), at), "options"];
    // `ModelSelection` still takes the old `provider` in place of `instanceId`.
    if (
      ast._tag === "Objects" &&
      wire._tag === "Objects" &&
      wire.propertySignatures.some((p: any) => p.name === "provider")
    )
      return ["t", compile(wire, at), compile(decoded(ast), at), "model"];
  }
  switch (ast._tag) {
    case "String":
      return ["s", 0, checksOf(ast, at)];
    case "Number":
      return ["n", checksOf(ast, at)];
    case "Boolean":
      return ["b"];
    case "Literal":
      return ["l", ast.literal];
    case "Null":
      return ["z"];
    case "Undefined":
    case "Never":
      return ["x"];
    case "Unknown":
    case "Declaration":
      return ["?"];
    case "Objects": {
      const props = ast.propertySignatures.map((p: any) => [
        p.name,
        // Optional on the wire, even when a default fills it in.
        p.type.context?.isOptional || (SchemaAST.toEncoded(p.type) as any).context?.isOptional ? 1 : 0,
        compile(p.type, `${at.endsWith(" ") ? `${at}` : at}.${p.name}`),
      ]);
      const index = ast.indexSignatures[0];
      return ["o", props, index ? compile(index.type, at) : null, checksOf(ast, at)];
    }
    case "Arrays":
      if (ast.elements.length) throw new Error("tuple parameters are not compiled");
      return ["a", compile(ast.rest[0], at), checksOf(ast, at)];
    case "Union": {
      const members = ast.types.flatMap((type: any) => {
        const node = compile(type, at);
        if (node[0] === "x") return [];
        const encoded: any = SchemaAST.toEncoded(type);
        return [[
          node,
          candidateTypes(encoded).join(" "),
          SchemaAST.collectSentinels(encoded).map((s: any) => [s.key, s.literal]),
        ]];
      });
      return members.length === 1 ? members[0][0] : ["|", members, expectedOf(ast)];
    }
    case "Suspend":
      return compile(ast.thunk(), at);
    default:
      throw new Error(`cannot compile ${ast._tag}`);
  }
};

// `meta.ts preview`: the strict input of each `preview_act` action and the results browser hosts
// answer with, which `tools/list` does not carry in this form.
if (process.argv[2] === "preview") {
  const contracts: Record<string, any> = await import("@t3tools/contracts");
  const of = (schema: any, at: string) => compile(Schema.toCodecJson(schema).ast, at);
  const shapes: Record<string, unknown> = {};
  for (const [action, schema] of Object.entries(contracts.PreviewAutomationActInputs)) shapes[`act.${action}`] = of(schema, `act.${action} `);
  for (const name of ["Status", "ResizeResult", "SetColorSchemeResult", "SelectResult", "RecordingStatus", "RecordingArtifact", "Snapshot", "SnapshotMetadata", "TimeoutDetail"])
    shapes[name] = of(contracts[`PreviewAutomation${name}`], `${name} `);
  console.log(JSON.stringify(shapes));
  process.exit(0);
}

const toolkits = NodeFS.readdirSync(NodePath.join(import.meta.dirname, "../mcp/toolkits"), {
  withFileTypes: true,
})
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

const access: Record<string, string> = {};
for (const dir of toolkits) {
  const source = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, `../mcp/toolkits/${dir}/handlers.ts`),
    "utf8",
  );
  for (const m of source.matchAll(/^\s+([a-z0-9_]+):\s+(?:McpToolAccess\.)?(\w+)[(<]/gm))
    access[m[1]!] ??= m[2]!;
  for (const m of source.matchAll(/^\s+([a-z0-9_]+),?$/gm)) access[m[1]!] ??= "";
}

const out: Record<string, unknown> = {};
for (const dir of toolkits) {
  const module: Record<string, any> = await import(`../mcp/toolkits/${dir}/tools.ts`);
  for (const value of Object.values(module)) {
    for (const tool of Object.values<any>(value?.tools ?? {})) {
      const enabled = Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen);
      out[tool.name] = {
        shown: enabled ? (predicates.get(enabled) ?? "unknown") : "",
        access: access[tool.name] ?? "",
        returnsFailures: tool.failureMode === "return",
        schema: compile(Schema.toCodecJson(tool.parametersSchema).ast, `${tool.name} `),
      };
    }
  }
}
out.tool_call = { shown: "hiddenFromOutsideClients", access: "", returnsFailures: false, schema: ["o", [], ["?"], []] };
console.log(JSON.stringify(out));
