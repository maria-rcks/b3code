// Writes pkg/hast/rehype_tests.blood: small inputs with what the JavaScript makes of them.
//   node tools/hast/tests.mjs pkg/hast
// A node is raw HTML, `T:text`, or `E:tag`, an element from Markdown that holds the text "k".
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { element_, raw_, rehype, root_, text_, pipeline } from "./cases.mjs";

const groups = {
  "nesting is repaired as a browser does": [
    ["<b>1<i>2</b>3</i>4"], ["<b>1<p>2</b>3</p>4"], ["<a href=x>1<div>2<a href=y>3</div>4"], ["<p>1<p>2</p></p>"],
    ["<h1>1<h2>2</h1>3"], ["<ul><li>1<li>2<ul><li>3</ul><li>4"], ["<b><b><b><b>1<p>2"], ["<b id=1><b id=2><b id=3><b id=4>1<p>2"],
    ["<dl><dt>1<dd>2<dt>3"], ["<em>1<table><tr><td>2</em>3"], ["</p>1</br>2"], ["<ruby>1<rt>2<rp>3</ruby>"],
    ["<details><summary>1</details>2"], ["<x-y>1<b>2</x-y>3"], ["<image src=a.png>"], ["<pre>\n\n1</pre>"],
  ],
  "tables keep only what a table may hold": [
    ["<table>1<tr>2<td>3</table>"], ["<table><b>1<tr><td>2"], ["<table> <tr> <td>1"], ["<tr><td>1<td>2"], ["<td>1"],
    ["<table><td>1<table><td>2</table>3</table>4"], ["<table><tr><td>1</tbody>2"], ["<table><caption>1<td>2"],
    ["<table><col>1"], ["<table><input type=checkbox><input type=hidden>"], ["<table><a href=x>1<tr><td>2<a href=y>3"],
    ["<table><select><option>1<tr><td>2"], ["<td>x</td>\0<td>y"],
  ],
  "raw text ends only at its own end tag": [
    ["<textarea><b>1</b></textarea><b>2</b>"], ["<script>1</b></script>2"], ["<style>1</styl>2</style>3"], ["<title>&amp;</title>"],
    ["<script><!--<script></script>1</script>2</script>3"], ["<plaintext>1</plaintext><b>2"], ["<noscript><b>1</b></noscript>"],
    ["<iframe>", "E:p", "</iframe>1"], ["<xmp>", "T:<b>", "</xmp>"], ["<style></l", "😀<tt"],
  ],
  "foreign content": [
    ["<svg><b>1</b></svg>2"], ["<svg><a>1</a><foreignObject><div>2</div></foreignObject></svg>"], ["<svg/>1<svg><g/>2</svg>"],
    ["<math><mi><b>1</b></mi><mglyph>2</math>"], ["<svg><![CDATA[1<b>]]></svg><![CDATA[2]]>3"], ["<svg><p>1"], ["<svg><title>1<b>2</title>3"],
  ],
  "templates": [["<template><b>1</template>2"], ["<template><td>1</template><p>2"], ["<table><template><tr><td>1</template><td>2"]],
  "forms and selects": [["<form>1<form>2</form>3"], ["<select><b>1<option>2<input>3"], ["<button>1<button>2"], ["<input>1"]],
  "character references": [
    ["&amp;&amp1&notit;&notin;&not"], ["<b>&lt</b>&ltx"], ["&#65;&#x41;&#x110000;&#0;&#150;&#xD800;"], ["&Kopf;&acE;&NotEqualTilde;"],
    ["&foo;&#;&#x;&"], ["<img alt='&lt=&ltx&lt;&lt'>"], ["1&am", "p;2"], ["&", "\r\n1"], ["&", "😀;"], ["<b>1&foo", "2"],
  ],
  "comments and declarations": [
    ["1<!--2-->3"], ["1<!-->2-->3"], ["1<!--2--!>3"], ["1<!--2<!---->3"], ["1<!x>2"], ["1<!DOCTYPE html>2"], ["1<?x?>2</ y>3"], ["<!-\r>"], ["<!😀</ x>"],
  ],
  "tags split across nodes": [
    ["<div", "E:p", "T:1"], ["<b title='", "x'>1"], ["<!--", "1-->2"], ["<b>", "E:p", "</b>1"], ["<div>", "E:p", "</div>1"], ["<p>", "E:p", "1</p>"], ["1<", "b>2"],
  ],
  "bare anchors that never close are text": [
    ["<a>"], ["<a>", "T:1", "</a>"], ["<a href=x>", "<a>", "T:1", "</a>", "</a>"], ["<a href=x>", "<a>", "T:1", "</a>"], ["<a>", "<textarea></a></textarea>"], ["< a>1<A >"],
  ],
  "attributes": [
    ["<b title=1 title=2 TITLE=3>1"], ["<img alt='a\"b' width=07 height=1px align=left>"], ["<ol start=0><li value=x>1"],
    ["<img src=x alt>"], ["<div itemscope itemtype='a  b'>1"], ["<b id=x name=y>1"], ["<b dir=ltr/lang='en'/>1"], ["<p.a#b.c>1"],
    ["<code class='language-js x math-inline'>1"], ["<td>1", "<td colspan=2 headers=' a b ' title=x>2"],
    ["<div data-codex-artifact-template data-display-name=x>1"], ["<area coords='1,2 3'>1"], ["<b>\0<i\0>1"],
  ],
  "links": [
    ["<a href='javascript:x'>1</a><a href='HTTPS://E.x'>2</a><a href='a:b'>3</a><a href='./a:b'>4</a>"],
    ["<a href='vscode://file/a b:1'>1</a><a href='VSCode://file/a'>2</a><a href='vscode://host/a b'>3</a>"],
    ["<a href='SANDBOX:/mnt/a.csv'>1</a><a href='sandbox:a.csv'>2</a>"], ["<a href='C:/a'>1</a><a href='FILE:///A'>2</a>"],
  ],
  "images": [
    ["<img src=a.png title=t>"], ["<p>1</p><img src=a.png><p>2</p>"], ["<img src=a.png>1"], ["<div><a href=x><img src=a.png></a></div>"],
    ["<img src='C:\\a\\b.png'>"], ["<img src='HTTP://E.x/a.png'>"],
    ["<picture><source media='(prefers-color-scheme: dark)' srcset='d.png 1x, e.png 2x'><source media='( prefers-color-scheme :LIGHT)' srcset=l.png,><source srcset=o.png><img src=a.png></picture>"],
    ["<picture><source media='(prefers-color-scheme: dark)' srcset='C:\\d.png'><img src=a.png></picture>"],
  ],
};

const quote = (s) =>
  `"${s.replace(/[\\"]/g, "\\$&").replace(/\$/g, "$$$$").replace(/[\0-\x1f\x7f-\x9f]/g, (c) => ({ "\n": "\\n", "\t": "\\t", "\r": "\\r" })[c] ?? `\\u{${c.charCodeAt(0).toString(16)}}`)}"`;
const build = (item) =>
  item.startsWith("E:") ? element_(item.slice(2), {}, [text_("k")]) : item.startsWith("T:") ? text_(item.slice(2)) : raw_(item);
function outline(node) {
  if (node.type === "text") return node.value;
  if (node.type === "root") return node.children.map(outline).join("");
  const props = Object.entries(node.properties).map(([k, v]) => ` ${k}=${Array.isArray(v) ? `[${v.join(",")}]` : v === true ? "true" : typeof v === "number" ? `#${v}` : `'${v}'`}`);
  return `<${node.tagName}${props.join("")}>${node.children.map(outline).join("")}</${node.tagName}>`;
}

let out = `/// Generated by tools/hast/tests.mjs: every expectation is what the web client's own packages give.
namespace hast

/// A tree as HTML-like text: \`'text'\`, \`#number\`, \`[list]\`, \`true\`.
priv fn outline(mut out: str, n: Node) {
    if n.kind == .Text { out.push(n.value); return }
    if n.kind == .Element {
        out.push("<\${n.tag}")
        for p in n.props {
            out.push(" \${p.name}=")
            out.push(match p.value {
                .Str(s) => "'$s'",
                .Num(x) => "#\${js_number_text(x)}",
                .Bool(b) => "$b",
                .List(items) => "[\${std.text.join(items, ",")}]",
            })
        }
        out.push(">")
    }
    for c in n.children { outline(mut out, c) }
    if n.kind == .Element { out.push("</\${n.tag}>") }
}

priv fn cleaned(nodes: Vec<str>) -> str {
    let root = Node { kind: .Root }
    for item in nodes {
        if item.starts_with("E:") {
            let e = element(item[2..].clone())
            e.children.push(text("k"))
            root.children.push(move e)
        } else if item.starts_with("T:") {
            root.children.push(text(item[2..].clone()))
        } else {
            root.children.push(Node { kind: .Raw, value: item.clone() })
        }
    }
    rehype(mut root)
    let out = ""
    outline(mut out, root)
    out
}
`;
for (const [name, inputs] of Object.entries(groups)) {
  out += `\ntest ${quote(name)} {\n`;
  for (const input of inputs) {
    const want = outline(rehype(root_(input.map(build)))).toWellFormed();
    out += `    assert cleaned([${input.map(quote).join(", ")}]) == ${quote(want)}\n`;
  }
  out += "}\n";
}
const sources = [
  [{ src: "a.png" }], [{ src: " <a b.png> " }], [{ src: "a.png", dataDarkSrc: "d.png" }, "dark"], [{ src: "a.png", dataDarkSrc: "d.png" }, "light"],
  [{ src: "C:\\a.png", dataLocalSrc: "C:\\a.png" }], [{ dataLocalSrc: "C:\\a.png", dataLightSrc: "l\\m.png" }, "light"], [{}],
];
out += `\ntest "the source of an image depends on the theme" {\n`;
for (const [properties, theme] of sources) {
  const got = pipeline.chatMarkdownImageSource(properties, theme);
  out += `    {\n        let n = element("img")\n${Object.entries(properties).map(([k, v]) => `        n.set_prop(${quote(k)}, .Str(${quote(v)}))\n`).join("")}`;
  const themed = theme ? `.Some(${theme === "dark"})` : ".None";
  const want = got ? `.Some(ImageSource { authored_src: ${quote(got.authoredSrc)}, classified_src: ${quote(got.classifiedSrc)} })` : ".None";
  out += `        assert image_source(n, ${themed}) == ${want}\n    }\n`;
}
out += "}\n";
writeFileSync(join(process.argv[2] ?? "pkg/hast", "rehype_tests.blood"), out);
