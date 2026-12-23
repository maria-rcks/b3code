#!/usr/bin/env node
// Writes pkg/server/weave/ from pkg/server/registry.blood: one world per line of `Packages`, and a
// gate for every service one world uses of another. docs/ARCHITECTURE.md, "Worlds", explains it.
//
//   node tools/weave/gen.mjs           write the files
//   node tools/weave/gen.mjs --check   fail when they are not what the registry asks for
//   node tools/weave/gen.mjs --list    the worlds, what each provides, needs and carries
//   node tools/weave/gen.mjs --unused  layers over a chain or a crossing service that no world has
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const OUT = path.join(root, "pkg/server/weave")
const mode = process.argv[2] ?? ""

// Chains every world may add to. The server asks the worlds itself instead of walking the chain:
// see pkg/server/chains.blood.
const TABLES = { "rpc.Methods": "Methods", "web.Routes": "Routes", "core.Loops": "Loops", "environment.Contrib": "Contrib" }

// ---------------------------------------------------------------- reading Blood

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (p !== OUT && !e.name.startsWith(".")) walk(p, out) }
    else if (e.name.endsWith(".blood") && !e.name.endsWith("_tests.blood") && e.name !== "package.blood") out.push(p)
  }
  return out
}

/** Blanks comments and the insides of strings, keeping every offset. */
function bare(src) {
  const out = src.split("")
  const blank = (a, b) => { for (let i = a; i < b; i++) if (out[i] !== "\n") out[i] = " " }
  let i = 0
  while (i < src.length) {
    if (src.startsWith("//", i)) { let e = src.indexOf("\n", i); if (e < 0) e = src.length; blank(i, e); i = e }
    else if (src.startsWith('"""', i)) { const e = src.indexOf('"""', i + 3); blank(i + 3, e); i = e + 3 }
    else if (src[i] === "r" && /^r#*"/.test(src.slice(i, i + 8)) && !/\w/.test(src[i - 1] ?? "")) {
      const h = /^r(#*)"/.exec(src.slice(i, i + 8))
      const e = src.indexOf('"' + h[1], i + h[0].length)
      blank(i + h[0].length, e); i = e + 1 + h[1].length
    }
    else if (src[i] === '"') {
      let e = i + 1
      while (e < src.length && src[e] !== '"' && src[e] !== "\n") e += src[e] === "\\" ? 2 : 1
      blank(i + 1, e); i = e + 1
    }
    else if (src[i] === "'") { const m = /^'(\\.|[^\\])'/.exec(src.slice(i, i + 4)); if (m) { blank(i + 1, i + m[0].length - 1); i += m[0].length } else i++ }
    else i++
  }
  return out.join("")
}

/** Handles that must be handed on, never dropped: they need `gate.boxed`. */
const LINEAR = /\b(Shared|Channel|Sink|Waker|Fd|Task|WaitFlag|Db)\b/

const PAIRS = { "(": ")", "{": "}", "[": "]" }
function closing(s, i) {
  let depth = 0
  for (; i < s.length; i++) {
    if (s[i] in PAIRS) depth++
    else if (s[i] === ")" || s[i] === "}" || s[i] === "]") { depth--; if (depth === 0) return i }
  }
  throw new Error("unbalanced")
}
/** Splits at top-level commas (and newlines, for lists that leave the commas out). */
function split(s, sep = ",") {
  const out = []
  let depth = 0, at = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === "(" || c === "{" || c === "[" || c === "<") depth++
    else if (c === ")" || c === "}" || c === "]" || (c === ">" && s[i - 1] !== "-")) depth--
    else if (depth === 0 && c === sep) { out.push(s.slice(at, i)); at = i + 1 }
  }
  out.push(s.slice(at))
  return out.map((x) => x.trim()).filter(Boolean)
}
const names = (s) => split(s).map((x) => x.replace(/\(.*$/s, "").trim())

const services = new Map(), layers = new Map(), bundles = new Map(), types = new Set(), fields = new Map()

function header(s, i) {
  // After a name: `default Layer` or `(params)`, `: Service`, `needs {..}`, `fails {..}`, in that order, up to the body.
  const h = { params: "", target: "", needs: "", fails: "" }
  const ws = () => { while (/\s/.test(s[i])) i++ }
  ws()
  const d = /^default\s+[\w.]+\s*/.exec(s.slice(i))
  if (d) i += d[0].length
  if (s[i] === "(") { const e = closing(s, i); h.params = s.slice(i + 1, e); i = e + 1; ws() }
  if (s[i] === ":") { const m = /^:\s*([\w.,\s]+?)\s*(?=needs\b|fails\b|\{)/.exec(s.slice(i)); h.target = m[1]; i += m[0].length; ws() }
  for (const w of ["needs", "fails"]) if (s.startsWith(w, i)) { i = s.indexOf("{", i); const e = closing(s, i); h[w] = s.slice(i + 1, e); i = e + 1; ws() }
  h.body = s[i] === "{" ? [i + 1, closing(s, i)] : [i, i]
  return h
}

/** The operations of a service body: name, parameters, result, failures. */
function ops(s) {
  const out = []
  const re = /(^|\n|;|\{)\s*(priv\s+)?fn\s+(\w+)\s*\(/g
  let m
  while ((m = re.exec(s))) {
    const open = re.lastIndex - 1, close = closing(s, open)
    let i = close + 1
    const ws = () => { while (s[i] === " ") i++ }
    ws()
    let ret = "", fails = ""
    if (s.startsWith("->", i)) {
      i += 2; ws()
      const start = i
      let depth = 0
      for (; i < s.length; i++) {
        const c = s[i]
        if (depth === 0 && (c === "\n" || c === "{" || c === ";" || c === "}" || /^\s(from|fails|needs)\b/.test(s.slice(i, i + 7)))) break
        if (c === "(" || c === "[" || c === "<") depth++
        else if (c === ")" || c === "]" || (c === ">" && s[i - 1] !== "-")) depth--
      }
      ret = s.slice(start, i).trim(); ws()
    }
    for (const w of ["from", "fails"]) {
      ws()
      if (s.startsWith(w, i)) { const o = s.indexOf("{", i), e = closing(s, o); if (w === "fails") fails = s.slice(o + 1, e); i = e + 1 }
    }
    ws()
    if (s[i] === "{") i = closing(s, i) + 1
    re.lastIndex = i
    const params = split(s.slice(open + 1, close)).map((p) => {
      const q = /^(?:(mut|move|view)\s+)?(\w+)\s*:\s*(.*?)(?:\s=\s.*)?$/s.exec(p)
      if (!q) throw new Error(`parameter: ${p}`)
      return { mode: q[1] ?? "", name: q[2], type: q[3].trim() }
    })
    out.push({ name: m[3], params, ret: ret || "()", fails: split(fails), priv: !!m[2] })
  }
  return out
}

/** Blood copies a struct or enum on its own when everything it holds copies; a `.clone()` of one is a lint warning. */
const parts = new Map()
const copiedTypes = new Map()
const SCALARS = new Set(["bool", "char", "u8", "u16", "u32", "u64", "i8", "i16", "i32", "i64", "f32", "f64"])
const copied = (type, ns) => {
  type = type.trim()
  if (SCALARS.has(type)) return true
  if (/^Option<.*>$/.test(type)) return copied(type.slice(7, -1), ns)
  const full = parts.has(`${ns}.${type}`) ? `${ns}.${type}` : type
  if (copiedTypes.has(full)) return copiedTypes.get(full)
  const part = parts.get(full)
  if (!part) return false
  copiedTypes.set(full, false)
  // Anything not understood counts as not copyable: a needless clone only warns, a missing one refuses.
  const lines = split(part.body.replace(/\n/g, ",")).filter((x) => !x.startsWith("@"))
  const typed = (x) => /^(?:(?:pub|priv)\s+)?\w+\s*:\s*(.*?)(?:\s=\s.*)?$/s.exec(x)?.[1] ?? "?"
  const held = part.kind === "struct"
    ? lines.map(typed)
    : lines.flatMap((x) => {
        const o = /^[\w.]+\s*(?:\(([\s\S]*)\)|\{([\s\S]*)\})?$/.exec(x)
        if (!o) return ["?"]
        return o[1] !== undefined ? split(o[1]) : o[2] !== undefined ? split(o[2]).map(typed) : []
      })
  const all = held.every((t) => copied(t, part.ns))
  copiedTypes.set(full, all)
  return all
}

for (const file of [...walk(path.join(root, "pkg")), ...walk(path.join(root, "vendor")), ...walk(path.join(root, "agentproc"))]) {
  const src = fs.readFileSync(file, "utf8")
  const s = bare(src)
  const n = /(^|\n)\s*namespace\s+([\w.]+)/.exec(s)
  if (!n) continue
  const ns = n[2]
  const rel = path.relative(root, file)
  if (rel.includes("/live/") || rel.includes("/live_host/")) continue
  let m
  const head = /(^|\n)((?:@[\w.]+(?:\([^)]*\))?\s*)*(?:pub |priv )?(?:shareable )?(?:linear )?(?:extern )?)(service|layer|bundle|struct|enum|type)\s+([\w.#]+)/g
  while ((m = head.exec(s))) {
    const [, , mods, kind, name] = m
    const full = `${ns}.${name}`
    if (kind === "struct" || kind === "enum") {
      const o = s.indexOf("{", head.lastIndex)
      if (/@derive\([^)]*\bCopy\b/.test(mods)) copiedTypes.set(name.includes(".") ? name : full, true)
      if (o >= 0) parts.set(name.includes(".") ? name : full, { ns, kind, body: s.slice(o + 1, closing(s, o)) })
    }
    if (/priv/.test(mods) && (kind === "struct" || kind === "enum" || kind === "type")) continue
    if (kind === "struct") {
      const o = s.indexOf("{", head.lastIndex)
      if (o >= 0) fields.set(full, s.slice(o + 1, closing(s, o)).split(/[,\n]/).map((x) => /^\s*(?:pub\s+)?(\w+)\s*:/.exec(x)?.[1]).filter(Boolean))
    }
    if (kind === "struct" || kind === "enum" || kind === "type") types.add(full)
    else if (kind === "bundle") {
      const o = s.indexOf("{", head.lastIndex), e = closing(s, o)
      bundles.set(full, { ns, items: names(s.slice(o + 1, e)) })
    } else {
      const h = header(s, head.lastIndex)
      const text = s.slice(...h.body)
      if (kind === "service") services.set(full, { ns, name, text, rel, foreign: /extern/.test(mods), priv: /priv/.test(mods) })
      else layers.set(full, { ns, name, rel, targets: split(h.target), needs: names(h.needs), fails: split(h.fails), params: split(h.params), state: (text.match(/(^|\n)    let /g) ?? []).length })
    }
  }
}

// ---------------------------------------------------------------- what the registry asks for

const find = (table, ns, name) => (table.has(`${ns}.${name}`) ? `${ns}.${name}` : table.has(name) ? name : null)
const serviceName = (ns, name) => find(services, ns, name) ?? name

function flatten(ns, name) {
  const b = find(bundles, ns, name)
  if (b) return bundles.get(b).items.flatMap((x) => flatten(bundles.get(b).ns, x))
  const l = find(layers, ns, name)
  if (!l) throw new Error(`the registry names ${name} (from ${ns}), which is neither a layer nor a bundle`)
  return [l]
}
function serviceSet(ns, name) {
  const b = find(bundles, ns, name)
  if (!b) return [serviceName(ns, name)]
  return bundles.get(b).items.flatMap((x) => {
    const at = bundles.get(b).ns
    const l = find(bundles, at, x) ? null : find(layers, at, x)
    return l && !find(services, at, x) ? layers.get(l).targets.map((t) => serviceName(layers.get(l).ns, t)) : serviceSet(at, x)
  })
}
const needsOf = (l) => [...new Set(layers.get(l).needs.flatMap((n) => serviceSet(layers.get(l).ns, n)))]
const targetsOf = (l) => layers.get(l).targets.map((t) => serviceName(layers.get(l).ns, t))

const ground = new Set(bundles.get("server.Ground").items.flatMap((x) => serviceSet("server", x)))
const registry = bundles.get("server.Packages").items
const worlds = registry.map((entry) => {
  const own = flatten("server", entry)
  const provides = new Set(own.flatMap(targetsOf))
  const needs = new Set(own.flatMap(needsOf))
  return { entry, own, provides, needs, id: entry.replace(/\.Live$/, "").replace(/\W/g, "_").toLowerCase() }
})
const seen = new Set()
for (const w of worlds) { if (seen.has(w.id)) throw new Error(`two worlds are called ${w.id}`); seen.add(w.id) }

const wraps = (l, s) => targetsOf(l).includes(s) && needsOf(l).includes(s)
// Per service, the worlds that provide it, in the registry's order: each wraps the one before it.
const givers = new Map()
for (const w of worlds) for (const s of w.provides) givers.set(s, [...(givers.get(s) ?? []), w])

const problems = []
for (const w of worlds) {
  w.via = new Map()      // service -> world it comes from
  w.bottom = []          // services whose chain starts here with the table's `None`
  for (const s of w.needs) {
    if (ground.has(s) || s.startsWith("std.") || services.get(s)?.foreign) continue
    const from = givers.get(s) ?? []
    const own = w.provides.has(s)
    const based = own && w.own.some((l) => targetsOf(l).includes(s) && !wraps(l, s))
    if (s in TABLES) { if (own && !based) w.bottom.push(s); if (!w.own.some((l) => needsOf(l).includes(s) && !targetsOf(l).includes(s))) continue; if (own) problems.push(`${w.entry} both adds to and reads the chain ${s}`); w.via.set(s, null); continue }
    if (own) {
      if (!based) {
        const at = from.indexOf(w)
        if (at === 0) problems.push(`${w.entry} wraps ${s}, which nothing before it provides`)
        else w.via.set(s, from[at - 1])
      }
      const reader = w.own.find((l) => needsOf(l).includes(s) && !targetsOf(l).includes(s))
      const later = from.slice(from.indexOf(w) + 1).filter((o) => o.own.some((l) => wraps(l, s)))
      if (reader && later.length) problems.push(`${reader} reads ${s} in ${w.entry}, but ${later[0].entry} wraps it later: split the bundle`)
      continue
    }
    if (from.length === 0) problems.push(`${w.entry} needs ${s}, which no package provides`)
    else w.via.set(s, from.at(-1))
  }
}
// What the server itself uses once every world is open.
const served = bundles.get("server.Served").items.map((x) => serviceName("server", x))
const servedVia = new Map(served.filter((s) => !(s in TABLES)).map((s) => [s, (givers.get(s) ?? []).at(-1)]))
for (const [s, w] of servedVia) if (!w) problems.push(`the server needs ${s}, which no package provides`)
if (problems.length) { console.error(problems.join("\n")); process.exit(1) }

for (const w of worlds) {
  w.carries = [...w.provides].filter((s) => s in TABLES || servedVia.get(s) === w || worlds.some((o) => o.via.get(s) === w)).sort()
}

// A world opens after the ones it calls, because a layer may call another while it is being built.
// Where two need each other the registry's order decides.
const order = []
{
  const state = new Map()
  const visit = (w) => {
    if (state.has(w)) return
    state.set(w, 1)
    for (const d of new Set(w.via.values())) if (d) visit(d)
    order.push(w)
  }
  for (const w of worlds) visit(w)
}

// ---------------------------------------------------------------- writing

/** Writes a type out in full, as the namespace of its service sees it. */
function qualify(ns, t) {
  return t.replace(/[A-Za-z_][\w#]*(?:\.[A-Za-z_][\w#]*)*/g, (p, at) => {
    if (/[\w.]/.test(t[at - 1] ?? "")) return p
    const parts = p.split(".")
    for (let n = parts.length; n > 0; n--) if (types.has(`${ns}.${parts.slice(0, n).join(".")}`)) return `${ns}.${p}`
    return p
  })
}
const plain = (s) => s.replace(/\W/g, "_")
const camel = (s) => s.split(/[._]/).map((x) => x[0].toUpperCase() + x.slice(1)).join("")
/** Stable from one registry to the next, so that adding a package leaves the other files alone. */
function hash(s) { let h = 0x811c9dc5; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0; return h }

// ---------------------------------------------------------------- trace names

// A call through a gate is a service call, which the TypeScript server traces. These carry its span's
// name; the rest are `Service.operation`, and waits, polls and accessors are not traced, as there.
const SPAN_NAMES = {
  "orch_model.EventSink.write": "orchestrationV2.EventSink.write",
  "orch_model.EventSink.write_all": "orchestrationV2.EventSink.writeAll",
  "orch_model.Orchestrator.dispatch": "orchestrationV2.dispatch.withReceipt",
  "orch_model.Orchestrator.dispatch_within": "orchestrationV2.dispatch.withReceipt",
  "orch_model.Records.thread": "ProjectionStore.readCanonicalProjection",
  "orch_model.Records.find_thread": "ProjectionStore.getThread",
  "orch_model.Records.run": "ProjectionStore.getRuntimeRecoveryProjection",
  "orch_model.Records.project": "ProjectStoreV2.getById",
  "orch_model.Records.projects": "ProjectStoreV2.listShells",
  "orch_model.Effects.run": "OrchestrationEffectExecutorV2.execute",
  "orch_core.EffectDesk.begin": "EffectOutbox.claim",
  "orch_core.EffectDesk.finish": "EffectOutbox.succeed",
  "orch_core.EffectDesk.cancel": "EffectOutbox.signalCancellations",
  "orch_model.Instances.get": "ProviderInstanceRegistry.getInstance",
  "orch_model.Adapters.capabilities": "ClaudeAdapterV2.getCapabilities",
  "orch_model.Adapters.plan_selection": "RuntimePolicyV2.resolve",
  "orch_threads.RunCheckpoints.baseline": "CheckpointService.captureBaseline",
  "orch_threads.RunCheckpoints.capture": "CheckpointCaptureServiceV2.execute",
  "orch_read.Transcripts.ensure": "orchestrationV2.threadManagement.ensureCommandTranscripts",
  "settings.Settings.update": "serverSettings.updateSettings",
}
const UNTRACED = new Set(["core.Loops", "environment.Contrib", "rpc.Methods", "rpc.Observer", "rpc.Presence", "web.Routes", "web.Gate", "web.Sockets", "orch_model.Commits", "terminal.Mailbox", "terminal.Outputs", "codex_host.Children", "vcs.Lines", "git_actions.Progress", "telemetry.Providers", "telemetry.Wire"])
const QUIET = /^(wait|await_|take|next|watch|tail|drain|stored|due|latest|current|version|is_|count|busy|touch|listen|unlisten|path|gauge|tick|ring|wake_fd|post|push|put_runs|stopping|peek|label|of$|continuation_key|has_background_work|applies_selection|workspace_held|cancelled|percent|step|mark_|info|ids|loaded|set_loaded)/

// Polled about once a second here, where TypeScript waits on a queue.
const POLLED = new Set(["orch_model.Records.events", "orch_model.Instances.list"])

function traceNames() {
  const rows = []
  for (const s of [...carried].sort()) {
    if (UNTRACED.has(s)) continue
    ops(services.get(s).text).filter((o) => !o.priv).forEach((o, k) => {
      const full = `${s}.${o.name}`
      if (POLLED.has(full) || (!SPAN_NAMES[full] && QUIET.test(o.name))) return
      const short = s.split(".").at(-1)
      const camelOp = o.name.replace(/_(\w)/g, (_, c) => c.toUpperCase())
      rows.push(`        (${hash(s) * 256 + k}, "${SPAN_NAMES[full] ?? `${short}.${camelOp}`}"),\n`)
    })
  }
  return `${HEAD}\n/// The span of each traced call through a gate.\npriv fn trace_names() -> Vec<(u64, str)> {\n    [\n${rows.join("")}    ]\n}\n`
}

const HEAD = "/// Written by tools/weave/gen.mjs from registry.blood. Do not edit; run it again.\nnamespace server\n"
const files = new Map()
const carried = new Set(worlds.flatMap((w) => w.carries))
const ids = new Map()

/** A `catch` arm for one error among several: it can only take the error apart, so it is put together again. */
function again(error, i, service, op) {
  const parts = fields.get(error)
  if (!parts) throw new Error(`${service}.${op.name}: ${error} is one of several errors and not a struct, so it cannot cross a gate`)
  return `${error} { ${parts.join(", ")} } => .Err(.E${i}(${error} { ${parts.map((x) => `${x}: ${x}.clone()`).join(", ")} }))`
}

for (const s of [...carried].sort()) {
  const svc = services.get(s)
  if (!svc) throw new Error(`no declaration of ${s}`)
  if (svc.priv) throw new Error(`${s} is private but used by another world`)
  const id = hash(s) * 256
  if (ids.has(id)) throw new Error(`${s} and ${ids.get(id)} have the same number`)
  ids.set(id, s)
  const p = plain(s)
  let out = HEAD, calls = "", via = "", answers = ""
  ops(svc.text).filter((o) => !o.priv).forEach((o, k) => {
    const ps = o.params.map((x, i) => {
      let type = qualify(svc.ns, x.type), box = type, wrap = ""
      if (/^view /.test(type)) box = type.slice(5)
      if (/^\[[^;]*\]$/.test(type)) { box = `Vec<${type.slice(1, -1)}>`; wrap = "slice" }
      if (/->/.test(type)) throw new Error(`${s}.${o.name} takes a function and cannot cross a gate`)
      return { ...x, name: `a${i}`, type, box, wrap }
    })
    const ret = qualify(svc.ns, o.ret)
    const errs = o.fails.map((e) => qualify(svc.ns, e))
    const muts = ps.filter((x) => x.mode === "mut")
    const failed = `Failed_${p}_${o.name}`
    let ending = ret
    if (errs.length === 1) ending = `Result<${ret}, ${errs[0]}>`
    if (errs.length > 1) {
      ending = `Result<${ret}, ${camel(failed)}>`
      out += `\npriv enum ${camel(failed)} { ${errs.map((e, i) => `E${i}(${e})`).join(", ")} }\n`
    }
    const back = [ending, ...muts.map((x) => x.box)]
    const backType = back.length > 1 ? `(${back.join(", ")})` : ending
    const argType = ps.length === 0 ? null : ps.length === 1 ? ps[0].box : `(${ps.map((x) => x.box).join(", ")})`
    const own = (x) => (x.mode === "move" ? `move ${x.name}` : x.wrap ? `[${copied(x.box.slice(4, -1), "") ? "x" : "x.clone()"} for x in ${x.name}]` : copied(x.type, "") ? x.name : `${x.name}.clone()`)
    const sign = ps.map((x) => `${x.mode ? x.mode + " " : ""}${x.name}: ${x.type}`).join(", ")
    const tail = `${ret === "()" ? "" : ` -> ${ret}`}`
    const failing = errs.length ? ` fails { ${errs.join(", ")} }` : ""
    // The caller's side.
    const box = argType === null ? "0" : `${ps.some((x) => x.mode === "move") ? "gate.boxed" : "std.hot.box_new"}<${argType}>(${ps.length === 1 ? own(ps[0]) : `(${ps.map(own).join(", ")})`})`
    calls += `\npriv fn ask_${p}_${o.name}(at: u64${ps.length ? ", " + sign : ""})${tail} needs { gate.Gates }${failing} {\n`
    const got = `std.hot.box_into_inner<${backType}>(gate.Gates.call(at, ${id + k}, ${box}))`
    if (muts.length) {
      calls += `    let (end, ${muts.map((_, i) => `m${i}`).join(", ")}) = ${got}\n`
      muts.forEach((x, i) => { calls += `    ${x.name} = move m${i}\n` })
    } else calls += `    let ${errs.length === 0 && ret === "()" ? "_end" : "end"} = ${got}\n`
    if (errs.length === 0) calls += ret === "()" ? "" : "    end\n"
    else {
      calls += `    match move end {\n        .Ok(v) => v\n`
      if (errs.length === 1) calls += "        .Err(e) => fail e\n"
      else calls += `        .Err(e) => match move e { ${errs.map((_, i) => `.E${i}(x) => fail x`).join(", ")} }\n`
      calls += "    }\n"
    }
    calls += "}\n"
    via += `    fn ${o.name}(${sign})${tail}${failing} { ask_${p}_${o.name}(${["at", ...ps.map((x) => (x.mode ? `${x.mode} ` : "") + x.name)].join(", ")})${errs.length ? "?" : ""} }\n`
    // The owner's side.
    answers += `        ${k} => {\n`
    if (ps.length === 1) answers += `            let a0 = std.hot.box_into_inner<${argType}>(arg)\n`
    if (ps.length > 1) answers += `            let (${ps.map((x) => x.name).join(", ")}) = std.hot.box_into_inner<${argType}>(arg)\n`
    const call = `${s}.${o.name}(${ps.map((x) => (x.mode ? `${x.mode} ` : "") + x.name).join(", ")})`
    if (errs.length === 0) answers += `            let end = ${call}\n`
    else if (errs.length === 1) answers += `            let end: ${ending} = try ${call}\n`
    else answers += `            let end: ${ending} = try { .Ok(${call}?) } catch { ${errs.map((e, i) => again(e, i, s, o)).join(", ")} }\n`
    answers += `            ${LINEAR.test(backType) ? "gate.boxed" : "std.hot.box_new"}<${backType}>(${back.length > 1 ? `(move end, ${muts.map((x) => `move ${x.name}`).join(", ")})` : "move end"})\n        }\n`
  })
  out += calls
  out += `\npriv layer ${camel(p)}Via(at: u64): ${s} needs { gate.Gates } {\n${via}}\n`
  out += `\npriv fn answer_${p}(op: u64, arg: u64) -> u64 needs { ${s} } {\n    match op {\n${answers}        _ => 0\n    }\n}\n`
  files.set(`${p}.blood`, out)
}

const NONE = { "rpc.Methods": "Below.Methods(AT)", "web.Routes": "Below.Routes(AT)", "core.Loops": "core.Loops.None", "environment.Contrib": "environment.Contrib.None" }
const place = new Map(order.map((w, i) => [w, i + 1]))
for (const w of worlds) {
  let out = HEAD
  const at = `WORLD_${w.id.toUpperCase()}`
  const layersOf = []
  for (const s of w.bottom) layersOf.push(NONE[s].replace("AT", at))
  for (const [s, from] of w.via) layersOf.push(from ? `${camel(plain(s))}Via(WORLD_${from.id.toUpperCase()})` : `Chained.${TABLES[s]}`)
  const fails = [...new Set(w.own.flatMap((l) => layers.get(l).fails.map((e) => qualify(layers.get(l).ns, e))))]
  const pad = "        "
  const body = `provide {\n${pad}    ${[...layersOf, w.entry].join(`,\n${pad}    `)},\n${pad}} { hold_${w.id}() }`
  out += `\npriv fn world_${w.id}() needs { Grounded } {\n`
  if (fails.length) {
    out += `    try {\n        ${body}\n    } catch {\n`
    for (const e of fails) out += `        ${fails.length === 1 ? "e" : e} => refuse_${plain(e)}(e)\n`
    out += "    }\n"
  } else out += `    ${body.replaceAll("\n    ", "\n")}\n`
  out += "}\n"
  const carries = w.carries
  out += `\npriv fn hold_${w.id}() needs { ${["gate.Gates", "gate.Sys", ...carries].join(", ")} } {\n`
  out += `    let _ = gate.Sys.enter(|op: u64, a: u64, b: u64, _c: std.ffi.Ctx| -> u64 {\n`
  out += `        if op == gate.OPEN { opened(${at}, a, b) } else { serve_${w.id}(op, a) }\n    }, std.ffi.Ctx.null())\n}\n`
  out += `\npriv fn serve_${w.id}(${carries.length ? "op" : "_op"}: u64, ${carries.length ? "arg" : "_arg"}: u64) -> u64${carries.length ? ` needs { ${carries.join(", ")} }` : ""} {\n`
  if (carries.length) out += `    match op / 256 {\n${carries.map((s) => `        ${hash(s)} => answer_${plain(s)}(op % 256, arg)\n`).join("")}        _ => 0\n    }\n`
  else out += "    0\n"
  out += "}\n"
  files.set(`world_${w.id}.blood`, out)
}
files.set("trace_names.blood", traceNames())

{
  let out = HEAD
  out += "\n/// Every world, in the order they open: one that calls another comes after it.\n"
  for (const w of order) out += `priv const WORLD_${w.id.toUpperCase()}: u64 = ${place.get(w)}\n`
  for (const [s, n] of Object.entries(TABLES)) {
    const has = worlds.filter((w) => w.carries.includes(s)).reverse()
    out += `\n/// The worlds that add to \`${s}\`, the last in the registry first.\npriv const ${n.toUpperCase()}_WORLDS: [u64; ${has.length}] = [${has.map((w) => `WORLD_${w.id.toUpperCase()}`).join(", ")}]\n`
  }
  out += "\n/// Opens world `at`, which opens the next one from inside; after the last, the server runs.\npriv fn enter_world(at: u64) needs { Grounded, Startup } {\n    match at {\n"
  for (const w of order) out += `        WORLD_${w.id.toUpperCase()} => world_${w.id}()\n`
  out += "        _ => serve_worlds()\n    }\n}\n"
  out += `\npriv fn serve_worlds() needs { Grounded, Startup } {\n    provide {\n        ${[...served.filter((s) => s in TABLES).map((s) => `Chained.${TABLES[s]}`), ...[...servedVia].map(([s, w]) => `${camel(plain(s))}Via(WORLD_${w.id.toUpperCase()})`)].join(",\n        ")},\n    } { serve_all() }\n}\n`
  files.set("worlds.blood", out)
}

if (mode === "--list") {
  for (const w of order) console.log(`${String(place.get(w)).padStart(3)} ${w.entry}\n      layers ${w.own.length}, carries ${w.carries.join(" ") || "nothing"}\n      from ${[...w.via].map(([s, f]) => `${s} (${f?.entry ?? "all"})`).join(", ") || "nobody"}`)
  process.exit(0)
}
if (mode === "--unused") {
  const used = new Set(worlds.flatMap((w) => w.own)), chains = new Set([...Object.keys(TABLES), "orch_model.Adapters", "orch_model.Effects", "providers.Drivers", "web.Gate", "web.Sockets"])
  const none = new Set()
  for (const [name, l] of layers) if (!used.has(name) && targetsOf(name).some((t) => chains.has(t) || givers.has(t) || carried.has(t)) && !name.endsWith("Via") && l.rel.startsWith("pkg/")) none.add(`${name}  (${targetsOf(name).join(", ")})  ${l.rel}`)
  console.log([...none].sort().join("\n"))
  const idle = worlds.flatMap((w) => w.own).filter((l) => /\.(None|Unavailable|Unwired|Off|NoSessions|Refused|Broken)$/.test(l))
  console.log(`\nstand-ins in the registry: ${idle.join(", ")}`)
  process.exit(0)
}
if (mode === "--check") {
  const have = fs.existsSync(OUT) ? fs.readdirSync(OUT) : []
  const stale = [...files].filter(([n, t]) => !have.includes(n) || fs.readFileSync(path.join(OUT, n), "utf8") !== t).map(([n]) => n)
  stale.push(...have.filter((n) => !files.has(n)))
  if (stale.length) { console.error(`pkg/server/weave is out of date (${stale.join(", ")}): run node tools/weave/gen.mjs`); process.exit(1) }
  process.exit(0)
}
fs.rmSync(OUT, { recursive: true, force: true })
fs.mkdirSync(OUT, { recursive: true })
for (const [n, t] of files) fs.writeFileSync(path.join(OUT, n), t)
console.log(`${worlds.length} worlds, ${carried.size} services cross between them`)
