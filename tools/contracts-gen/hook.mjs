// Keeps the user function behind every Schema filter, so the generator can identify it.
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    // `Schema.brand` leaves no trace in the AST, so record the brand there.
    if (url.endsWith("/effect/dist/Schema.js")) {
      const source = String(result.source).replace(
        /(export function brand\(identifier\) \{\s*return schema => make\()schema\.ast,/,
        "$1Object.assign(Object.create(Object.getPrototypeOf(schema.ast)), schema.ast, { annotations: { ...schema.ast.annotations, t3Brand: identifier } }),",
      );
      if (!source.includes("t3Brand")) throw new Error("brand hook did not apply");
      return { ...result, source };
    }
    // The server's own commands are not exported; the orchestrator needs one union of both.
    if (url.endsWith("/contracts/src/orchestrationV2.ts")) {
      const source = String(result.source).replace("const OrchestrationV2InternalCommand = Schema.Union(", "export const OrchestrationV2InternalCommand = Schema.Union(");
      if (!source.includes("export const OrchestrationV2InternalCommand")) throw new Error("internal command hook did not apply");
      return { ...result, source: `${source}\nexport const OrchestrationV2ServerCommand = Schema.Union([...OrchestrationV2Command.members, ...OrchestrationV2InternalCommand.members]);\n` };
    }
    if (!url.endsWith("/effect/dist/SchemaAST.js")) return result;
    const source = String(result.source).replace(
      /export function makeFilter\(filter, annotations, aborted = false\) \{\s*return (new Filter\([^\n]*\));/,
      "export function makeFilter(filter, annotations, aborted = false) { const made = $1; made.run.inner = filter; return made;",
    );
    if (!source.includes("made.run.inner = filter")) throw new Error("makeFilter hook did not apply");
    return { ...result, source };
  },
});
