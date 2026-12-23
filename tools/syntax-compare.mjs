// node tools/syntax-compare.mjs: prints texts that are not JSON with this Node's message, as Blood test rows.
const texts = ["nope", "", "  ", "{", "[", "[1", "[1,", "[1,]", '{"a"', '{"a":', '{"a":1', '{"a":1,', '{"a":1,}', "{a:1}", '{"a" 1}', '{"a":1 "b":2}', "[1 2]", '["a" "b"]', "1 2", "{} x", "tru", "nul", "-", "-a", "01", "1.", "1.x", "1e", "1e+", ".5", "+1", '"a', '"a\\', '"\\x"', '"\\u12"', '"\\u12', '"a\nb"', "\n\n x", '{\n"a": x}', "undefined", "NaN", "Infinity", "[object Object]", "'a'", "é", '"é" é', '["😀", x]', "x".repeat(30), "x".repeat(60), `[${"1,".repeat(30)}x${",1".repeat(30)}]`, `[${"1,".repeat(30)}x]`, `[x${",1".repeat(30)}]`, `[1,1,1,1,x${",1".repeat(30)}]`, `[1,1,1,1,1,x${",1".repeat(30)}]`, `[${"1,".repeat(30)}x,1,1,1,1]`, `[${"1,".repeat(30)}x,1,1,1,1,1]`, "[1,1,1,1,1,1,1,1,x]", "[1,1,1,1,1,1,1,1,1,x]", "[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,x]", "[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,x]", "[1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,x]"];
for (const t of texts) {
  try {
    JSON.parse(t);
  } catch (e) {
    console.log(`        (${JSON.stringify(t).replaceAll("$", "$$")}, ${JSON.stringify(e.message).replaceAll("$", "$$")}),`);
  }
}
