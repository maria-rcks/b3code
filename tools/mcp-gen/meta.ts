// Prints what `tools/list` does not show: each tool's visibility predicate, the access rule its
// handler declares, and its parameter schema compiled to the small form `pkg/mcp/validate.blood`
// reads.
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";
import { McpSchema } from "effect/ai";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as C from "../mcp/McpInvocationContext.ts";

const predicates = new Map<unknown, string>(
  Object.entries(C)
    .filter(([name]) => /^(hidden|linked)/.test(name))
    .map(([name, fn]) => [fn, name]),
);

const checksOf = (ast: any) => {
  const out: Array<Array<unknown>> = [];
  const add = (check: any) => {
    if (check._tag === "FilterGroup") return check.checks.forEach(add);
    const expected: string | undefined = check.annotations?.expected;
    const meta = check.annotations?.representation;
    if (expected === undefined) return;
    const kind = meta?.id?.replace("effect/schema/is", "") ?? expected;
    out.push([kind, meta?.payload ?? null, expected]);
  };
  (ast.checks ?? []).forEach(add);
  return out;
};

const compile = (ast: any): any => {
  if (ast.encoding) {
    const wire = ast.encoding[ast.encoding.length - 1].to;
    // A string that holds JSON for the value.
    if (wire.annotations?.expected === "a string that will be decoded as JSON")
      return ["j", compile({ ...ast, encoding: undefined })];
    if (wire._tag === "Null" && ast._tag === "Undefined") return ["z"];
    if (ast._tag === "String") return ["s", 1, checksOf(ast)];
    if (ast._tag === "Unknown") return ["?"];
  }
  switch (ast._tag) {
    case "String":
      return ["s", 0, checksOf(ast)];
    case "Number":
      return ["n", checksOf(ast)];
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
        p.type.context?.isOptional ? 1 : 0,
        compile(p.type),
      ]);
      const index = ast.indexSignatures[0];
      return ["o", props, index ? compile(index.type) : null];
    }
    case "Arrays":
      if (ast.elements.length) throw new Error("tuple parameters are not compiled");
      return ["a", compile(ast.rest[0]), checksOf(ast)];
    case "Union": {
      const members: Array<any> = [];
      for (const type of ast.types) {
        const node = compile(type);
        if (node[0] === "|") members.push(...node[1]);
        else if (node[0] !== "x") members.push(node);
      }
      return members.length === 1 ? members[0] : ["|", members];
    }
    case "Suspend":
      return compile(ast.thunk());
    default:
      throw new Error(`cannot compile ${ast._tag}`);
  }
};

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
        schema: compile(Schema.toCodecJson(tool.parametersSchema).ast),
      };
    }
  }
}
out.tool_call = { shown: "hiddenFromOutsideClients", access: "", returnsFailures: false, schema: ["o", [], ["?"]] };
console.log(JSON.stringify(out));
