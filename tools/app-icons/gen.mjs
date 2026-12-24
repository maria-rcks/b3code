// Writes app/look/icon_data.blood: the strokes of the Lucide icons the window uses, from the paths of
// the same `lucide-react` T3 Code uses.
//   node tools/app-icons/gen.mjs <T3 Code checkout>
import fs from "node:fs";
import path from "node:path";

const icons = path.join(process.argv[2], "apps/web/node_modules/lucide-react/dist/esm/icons");
const NAMES = {
  SidebarClose: "panel-left-close", SidebarShow: "panel-left", Search: "search", Folder: "folder", Compose: "square-pen", Clock: "clock", Check: "check",
  Done: "circle-check", Machine: "server", Down: "chevron-down", Right: "chevron-right", Left: "arrow-left", Settings: "settings", Pulls: "git-pull-request-arrow",
  Issues: "circle-dot", Usage: "chart-no-axes-column", Details: "square-menu", PanelBottom: "panel-bottom", PanelRight: "panel-right", Files: "folder-closed",
  Plus: "plus", Branch: "git-branch", Publish: "cloud-upload", Changes: "file-diff", Close: "x", Working: "circle-dashed", Waiting: "circle-dot-dashed",
  Question: "message-circle-question-mark", Approval: "shield-question-mark", Failed: "circle-alert", Woke: "alarm-clock", Offline: "unplug", Undo: "undo-2",
  Find: "text-search", NewOnBranch: "message-square-plus", Pin: "pin", Unpin: "pin-off", Rename: "pencil", Refresh: "refresh-cw", Unread: "mail-open", Move: "folder",
  Timer: "timer", Copy: "copy", Archive: "archive", Delete: "trash-2", Thread: "message-square", Hash: "hash", Bug: "bug", Link: "link", LinkTwo: "link-2", NoProject: "message-square-dashed", Restart: "rotate-ccw", Unguarded: "shield-off",
  Up: "arrow-up", ArrowDown: "arrow-down", Pull: "cloud-download", Commit: "git-commit-horizontal", Play: "play", FolderPlus: "folder-plus", FolderGit: "folder-git-2",
  Palette: "palette", Monitor: "monitor", Sun: "sun", Moon: "moon", FileSearch: "file-search", Code: "square-code", ExternalLink: "external-link",
  Lock: "lock", Open: "lock-open", Square: "square", Mic: "mic", Clip: "paperclip", More: "ellipsis", Wrap: "text-wrap", Reply: "reply", Fork: "git-fork",
  // The timeline's rows.
  Terminal: "terminal", File: "file-plus", Globe: "globe", Wrench: "wrench", List: "list-todo", Agent: "bot", Alert: "circle-alert", Stop: "circle-stop", Shield: "shield", Thought: "brain", Eye: "eye", Talk: "message-circle", Hammer: "hammer",
  // Access.
  Shut: "shield-off", Pen: "pen-line", Checked: "shield-check", Raise: "chevron-up",
};

const TAU = Math.PI * 2;
const PER_VALUE = 55;
const text = (v) => {
  let n = Math.round(v * 1000) + 40000;
  let out = "";
  for (let i = 0; i < 3; i++) {
    out = String.fromCharCode(0x25 + (n % PER_VALUE)) + out;
    n = Math.floor(n / PER_VALUE);
  }
  return out;
};

/** The circle of an SVG arc with equal radii: center, radius, start and end angle. */
function arc(x0, y0, r, large, sweep, x1, y1) {
  const dx = (x0 - x1) / 2, dy = (y0 - y1) / 2, half = Math.hypot(dx, dy);
  if (half > r) r = half;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (r * r - half * half) / (half * half)));
  const cx = k * dy + (x0 + x1) / 2, cy = -k * dx + (y0 + y1) / 2;
  const from = Math.atan2(y0 - cy, x0 - cx);
  let to = Math.atan2(y1 - cy, x1 - cx);
  if (sweep && to < from) to += TAU;
  if (!sweep && to > from) to -= TAU;
  return ["A", cx, cy, r, from, to];
}

/** An arc of an upright ellipse as cubics, a quarter turn at most each. */
function ellipse(x0, y0, rx, ry, large, sweep, x1, y1) {
  const f = ry / rx, [, cx, cy, r, from, to] = arc(x0, y0 / f, rx, large, sweep, x1, y1 / f);
  const n = Math.ceil(Math.abs(to - from) / (Math.PI / 2)), step = (to - from) / n, k = (4 / 3) * Math.tan(step / 4);
  return Array.from({ length: n }, (_, i) => {
    const a = from + i * step, b = a + step, at = (u, v) => [cx + r * u, (cy + r * v) * f];
    return ["C", ...at(Math.cos(a), Math.sin(a)), ...at(Math.cos(a) - k * Math.sin(a), Math.sin(a) + k * Math.cos(a)),
      ...at(Math.cos(b) + k * Math.sin(b), Math.sin(b) - k * Math.cos(b)), ...at(Math.cos(b), Math.sin(b))];
  });
}

function segments(d) {
  const out = [];
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g);
  // Arc flags can be written without a space after them.
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, op = "", cx = 0, cy = 0, last = "";
  const num = () => Number(tokens[i++]);
  const flag = () => {
    const t = tokens[i];
    if (t.length > 1 && /^[01]/.test(t)) { tokens[i] = t.slice(1); return Number(t[0]); }
    i++;
    return Number(t);
  };
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) op = tokens[i++];
    const rel = op === op.toLowerCase(), bx = rel ? x : 0, by = rel ? y : 0, up = op.toUpperCase();
    if (up === "M") { x = bx + num(); y = by + num(); sx = x; sy = y; op = rel ? "l" : "L"; }
    else if (up === "Z") { if (x !== sx || y !== sy) out.push(["L", x, y, sx, sy]); x = sx; y = sy; }
    else if (up === "L" || up === "H" || up === "V") {
      const nx = up === "V" ? x : bx + num(), ny = up === "H" ? y : by + num();
      out.push(["L", x, y, nx, ny]); x = nx; y = ny;
    } else if (up === "C" || up === "S") {
      const c1 = up === "S" ? (/[CS]/.test(last) ? [2 * x - cx, 2 * y - cy] : [x, y]) : [bx + num(), by + num()];
      const c2 = [bx + num(), by + num()], to = [bx + num(), by + num()];
      out.push(["C", x, y, ...c1, ...c2, ...to]); [cx, cy] = c2; [x, y] = to;
    } else if (up === "A") {
      const rx = num(), ry = num(); num();
      const large = flag(), sweep = flag(), nx = bx + num(), ny = by + num();
      if (rx !== ry) out.push(...ellipse(x, y, rx, ry, large, sweep, nx, ny));
      else if (nx !== x || ny !== y) out.push(arc(x, y, rx, large, sweep, nx, ny));
      x = nx; y = ny;
    } else throw new Error(op + " in " + d);
    last = up;
  }
  return out;
}

const shape = ([tag, p]) => {
  const n = (k) => Number(p[k] ?? 0);
  if (tag === "path") return segments(p.d);
  if (tag === "circle") return [["A", n("cx"), n("cy"), n("r"), 0, TAU]];
  if (tag === "line") return [["L", n("x1"), n("y1"), n("x2"), n("y2")]];
  if (tag === "rect") {
    const [x, y, w, h] = ["x", "y", "width", "height"].map(n), r = Number(p.rx ?? p.ry ?? 0);
    return segments(r
      ? `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
      : `M${x} ${y}h${w}v${h}h${-w}Z`);
  }
  if (tag === "polyline" || tag === "polygon") return segments("M" + p.points + (tag === "polygon" ? "Z" : ""));
  throw new Error(tag);
};

const packed = {};
for (const [name, file] of Object.entries(NAMES)) {
  const at = path.join(icons, file + ".js");
  const source = fs.existsSync(at) ? fs.readFileSync(at, "utf8") : (() => { throw new Error("no icon " + file); })();
  const alias = /export \{ default \} from '\.\/(.*)\.js'/.exec(source);
  const node = /const __iconNode = (\[[\s\S]*?\n?\]);\nconst /.exec(alias ? fs.readFileSync(path.join(icons, alias[1] + ".js"), "utf8") : source);
  const list = new Function("return " + node[1])();
  packed[name] = list.flatMap(shape).map(([op, ...v]) => op + v.map(text).join("")).join("");
}
const names = Object.keys(NAMES);
fs.writeFileSync(path.join(import.meta.dirname, "../../app/look/icon_data.blood"), `/// Written by tools/app-icons/gen.mjs from Lucide (ISC). Do not edit.
///
/// Covers [[Lucide]].
namespace look

/// Each stroke is a letter with its numbers: \`L\` a line's two points, \`C\` a cubic's four, \`A\` an arc's
/// center, radius and two angles. A number is three characters.
@derive(Copy, Eq, Show)
pub enum Lucide {
${names.map((n) => "    " + n).join("\n")}
}

priv fn strokes(l: Lucide) -> view str {
    match l {
${names.map((n) => `        .${n} => "${packed[n]}"`).join("\n")}
    }
}
`);
console.log(names.length, "icons,", Object.values(packed).join("").length, "bytes");
