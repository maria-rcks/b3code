// Page-side code the Blood server browser runs in an isolated world, which page scripts cannot
// reach. Ported from playwright-core's server (ariaSnapshotRenderer, yaml) and from
// apps/server/src/preview/ServerBrowserPage.ts and ServerBrowser.ts. `gen.mjs` embeds it.
(() => {
  const yamlStringNeedsQuotes = (str) => {
    if (str.length === 0) return true;
    if (/^\s|\s$/.test(str)) return true;
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(str)) return true;
    if (/^-/.test(str)) return true;
    if (/[\n:](\s|$)/.test(str)) return true;
    if (/\s#/.test(str)) return true;
    if (/[\n\r]/.test(str)) return true;
    if (/^[&*\],?!>|@"'#%]/.test(str)) return true;
    if (/[{}`]/.test(str)) return true;
    if (/^\[/.test(str)) return true;
    if (!isNaN(Number(str)) || ["y", "n", "yes", "no", "true", "false", "on", "off", "null"].includes(str.toLowerCase()))
      return true;
    return false;
  };
  const yamlKey = (str) => (yamlStringNeedsQuotes(str) ? `'` + str.replace(/'/g, `''`) + `'` : str);
  const yamlValue = (str) => {
    if (!yamlStringNeedsQuotes(str)) return str;
    return (
      '"' +
      str.replace(/[\\"\x00-\x1f\x7f-\x9f]/g, (c) => {
        switch (c) {
          case "\\":
            return "\\\\";
          case '"':
            return '\\"';
          case "\b":
            return "\\b";
          case "\f":
            return "\\f";
          case "\n":
            return "\\n";
          case "\r":
            return "\\r";
          case "\t":
            return "\\t";
          default:
            return "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0");
        }
      }) +
      '"'
    );
  };

  const render = (snapshot) => {
    const lines = [];
    const indent = (depth) => "  ".repeat(depth);
    const visitText = (text, depth) => {
      const escaped = yamlValue(text);
      if (escaped) lines.push(indent(depth) + "- text: " + escaped);
    };
    const createKey = (node) => {
      let key = node.role;
      if (node.name && node.name.length <= 900) key += " " + JSON.stringify(node.name);
      if (node.checked === "mixed") key += ` [checked=mixed]`;
      if (node.checked === true) key += ` [checked]`;
      if (node.disabled) key += ` [disabled]`;
      if (node.expanded) key += ` [expanded]`;
      if (node.active) key += ` [active]`;
      if (node.invalid === "grammar" || node.invalid === "spelling") key += ` [invalid=${node.invalid}]`;
      if (node.invalid === true) key += ` [invalid]`;
      if (node.level) key += ` [level=${node.level}]`;
      if (node.pressed === "mixed") key += ` [pressed=mixed]`;
      if (node.pressed === true) key += ` [pressed]`;
      if (node.selected === true) key += ` [selected]`;
      if (node.ariaHidden) key += ` [aria-hidden]`;
      if (node.ref) {
        key += ` [ref=${node.ref}]`;
        if (node.cursor === "pointer") key += " [cursor=pointer]";
      }
      if (node.box) key += ` [box=${node.box.x},${node.box.y},${node.box.width},${node.box.height}]`;
      return key;
    };
    const visit = (node, depth) => {
      if (node.role === "text") return visitText(node.text || "", depth);
      const escapedKey = indent(depth) + "- " + yamlKey(createKey(node));
      const props = [];
      if (node.url !== undefined) props.push(["url", node.url]);
      if (node.placeholder !== undefined) props.push(["placeholder", node.placeholder]);
      if (node.text === undefined && !props.length && !node.children?.length) {
        lines.push(escapedKey);
      } else if (node.text !== undefined && !props.length) {
        lines.push(escapedKey + ": " + yamlValue(node.text));
      } else {
        lines.push(escapedKey + ":");
        for (const [name, value] of props) lines.push(indent(depth + 1) + "- /" + name + ": " + yamlValue(value));
        if (node.text !== undefined) visitText(node.text, depth + 1);
        else
          for (const child of node.children || [])
            if (typeof child === "string") visitText(child, depth + 1);
            else visit(child, depth + 1);
      }
    };
    for (const node of snapshot) visit(node, 0);
    return lines.join("\n");
  };

  // `frames` maps an iframe's ref to the nodes of its document, as Playwright merges them.
  const mergeFrames = (tree, frames) => {
    const merge = (node) => {
      if (typeof node === "string") return;
      if (node.role === "iframe" && typeof node.ref === "string") {
        const child = frames[node.ref];
        if (child?.length) {
          node.children = child;
          child.forEach(merge);
        }
        return;
      }
      (node.children || []).forEach(merge);
    };
    tree.forEach(merge);
    return tree;
  };

  const MASKED_VALUE = "••••••••";
  const MAX_VISIBLE_TEXT_LENGTH = 20_000;

  const withoutDataPayload = (url) => {
    const value = url
      .replace(/^["']/, "")
      .replace(/\\(x[\da-f]{2}|u[\da-f]{4}|.)/gi, (_escape, code) =>
        code.length > 1
          ? String.fromCharCode(Number.parseInt(code.slice(1), 16))
          : ({ t: "\t", n: "\n", r: "\r", '"': '"', "\\": "\\" }[code] ?? "\u0001"),
      )
      .replace(/[\t\n\r]/g, "")
      .replace(/^[\u0000-\u0020]+/, "");
    const parsed = /^data:([^,;]*)/i.exec(value);
    if (!parsed) return url;
    const type = parsed[1].trim();
    const mediaType = /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(type) ? type : "";
    return `data:${mediaType},…`;
  };

  const consoleText = (text) => text.replace(/(?<![a-z\d])data:[^,;]*[,;][\s\S]*/i, withoutDataPayload);

  const withoutTreeDataPayloads = (tree) =>
    tree
      .split("\n")
      .map((line) => {
        const url = /^(\s*- \/url: )(.*)$/s.exec(line);
        return url ? url[1] + withoutDataPayload(url[2]) : line;
      })
      .join("\n");

  const VALUE_TOO_LONG = "A password field holds a value too long to hide, so no snapshot was taken.";

  const dottedPattern = (values) => {
    const sources = values
      .flatMap((value) => {
        const json = JSON.stringify(value).slice(1, -1);
        const quoted = value.replace(/[\\"\p{Cc}]/gu, (char) =>
          '\\"\b\f\n\r\t'.includes(char)
            ? JSON.stringify(char).slice(1, -1)
            : `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
        );
        const forms = [value, json, quoted].flatMap((form) => [form, form.replaceAll("'", "''")]);
        return [...new Set(forms)].map((form) => ({ form, word: value.length < 4 }));
      })
      .toSorted((a, b) => b.form.length - a.form.length)
      .map(({ form, word }) => {
        const literal = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return word ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal;
      });
    if (sources.length === 0) return undefined;
    const pattern = new RegExp(sources.join("|"), "gu");
    try {
      pattern.test("");
      pattern.test("\u2022");
    } catch {
      throw new Error(VALUE_TOO_LONG);
    }
    return pattern;
  };

  const TREE_LINE =
    /^(\s*- '?[^\s"':]+)( "(?:[^"\\]|\\.)*"| \/(?:.*?\/)?)?((?: \[(?:active|checked(?:=mixed)?|disabled|expanded|level=\d+|pressed(?:=mixed)?|selected|ref=(?:f\d+)?e\d+|cursor=pointer|box=-?\d+,-?\d+,\d+,\d+)\])*'?)(:.*)?$/;

  const maskTree = (tree, dotted) =>
    tree
      .split("\n")
      .map((line) => {
        const node = TREE_LINE.exec(line);
        const name = node?.[1]?.length ?? 0;
        const attributes = name + (node?.[2]?.length ?? 0);
        const end = attributes + (node?.[3]?.length ?? 0);
        const kept = (from, to) => to <= name || (from >= attributes && to <= end);
        return line.replace(dotted, (match, offset) => (kept(offset, offset + match.length) ? match : MASKED_VALUE));
      })
      .join("\n");

  // The text and tree a snapshot hands out: password values hidden, `data:` payloads dropped,
  // refs renamed to this snapshot's generation.
  const redact = ({ tree, visibleText, url, values, generation }) => {
    const dotted = dottedPattern(values);
    const redacted = withoutTreeDataPayloads(tree);
    const refs = {};
    const accessibilityTree = (dotted ? maskTree(redacted, dotted) : redacted)
      .slice(0, MAX_VISIBLE_TEXT_LENGTH)
      .replace(/\[ref=((?:f\d+)?e\d+)\]/g, (_match, nativeRef) => {
        const ref = `t3-${generation}-${nativeRef}`;
        refs[ref] = nativeRef;
        return `[ref=${ref}]`;
      });
    const mask = (text) => (dotted ? text.replace(dotted, MASKED_VALUE) : text);
    return {
      url: withoutDataPayload(url),
      visibleText: mask(visibleText).slice(0, MAX_VISIBLE_TEXT_LENGTH),
      accessibilityTree,
      refs,
    };
  };

  // Cut between grapheme clusters: half an emoji serializes to a lone surrogate escape.
  const cutText = (text, limit) => {
    if (text.length <= limit) return text;
    let kept = "";
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
      if (kept.length + segment.length > limit) break;
      kept += segment;
    }
    return kept;
  };

  return { render, mergeFrames, redact, consoleText, withoutDataPayload, cutText, VALUE_TOO_LONG };
})()
