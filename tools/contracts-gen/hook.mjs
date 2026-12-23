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
    if (!url.endsWith("/effect/dist/SchemaAST.js")) return result;
    const source = String(result.source).replace(
      /export function makeFilter\(filter, annotations, aborted = false\) \{\s*return (new Filter\([^\n]*\));/,
      "export function makeFilter(filter, annotations, aborted = false) { const made = $1; made.run.inner = filter; return made;",
    );
    if (!source.includes("made.run.inner = filter")) throw new Error("makeFilter hook did not apply");
    return { ...result, source };
  },
});
