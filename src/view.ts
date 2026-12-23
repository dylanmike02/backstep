/** Turns the recorded state at one moment into plain data to draw. Knows nothing about the DOM. */
import { children } from "./lang/check.ts";
import { className, errorText, ownKeys, quote } from "./lang/format.ts";
import { type Target, type Trace, changes } from "./lang/trace.ts";
import { Arr, Env, Fn, type Frame, Getter, type HeapValue, Iter, MapVal, Obj, SetVal, type Slot, UNSET, type Value, isHeap } from "./lang/values.ts";

export interface Cell {
  text: string;
  type: "number" | "string" | "atom" | "function" | "ref";
  /** Id of the heap box this points at, when type is "ref". */
  ref?: number;
}
export interface Entry { name: string; cell: Cell; keyCell?: Cell; target: Target; changed: boolean }
export interface FrameView { name: string; entries: Entry[]; captured: Entry[]; returns: Cell | null }
export interface Pointer { name: string; index: number }
export interface Box {
  id: number;
  kind: "array" | "grid" | "object" | "map" | "set" | "function";
  title: string;
  entries: Entry[];
  hidden: number; // entries left out because there are too many
  /** For grids: the rows, which are boxes of their own but drawn inside this one. */
  rows?: Box[];
  pointers: Pointer[];
  /** Largest value, if this is worth drawing as bars. */
  max?: number;
  children: number[];
}
export interface View { frames: FrameView[]; boxes: Map<number, Box>; order: number[]; hiddenBoxes: number }

const MAX_ENTRIES = 60, MAX_BOXES = 120;

/** Source text of names a function uses but might not define: candidates for captured variables. */
const usedNames = new WeakMap<object, Set<string>>();
function identifiers(node: any): Set<string> {
  let set = usedNames.get(node);
  if (!set) {
    set = new Set();
    const visit = (n: any) => { if (n.type === "Identifier") set!.add(n.name); children(n).forEach(visit); };
    visit(node);
    usedNames.set(node, set);
  }
  return set;
}

/** Variables of enclosing functions (not globals) that a function refers to. */
function captured(fn: Fn): [Env, string][] {
  if (!fn.node) return [];
  const out: [Env, string][] = [], used = identifiers(fn.node), seen = new Set<string>();
  for (let e = fn.env; e?.parent; e = e.parent) {
    for (const [name, v] of e.vars) {
      if (seen.has(name) || !used.has(name) || v === UNSET || v === fn || hiddenName(name)) continue;
      seen.add(name);
      out.push([e, name]);
    }
  }
  return out;
}
const hiddenName = (name: string) => name[0] === "\0" || name === "this";

/** Expressions such as `list[i]` in the running function, used to mark positions in arrays. */
interface Access { object: any; index: string }
const accesses = new WeakMap<object, Access[]>();
function indexing(body: any): Access[] {
  let list = accesses.get(body);
  if (!list) {
    list = [];
    const visit = (n: any): void => {
      if (n !== body && /Function/.test(n.type)) return;
      if (n.type === "MemberExpression" && n.computed && n.property.type === "Identifier" && simple(n.object)) list!.push({ object: n.object, index: n.property.name });
      children(n).forEach(visit);
    };
    visit(body);
    accesses.set(body, list);
  }
  return list;
}
const simple = (n: any): boolean => n.type === "Identifier" || n.type === "ThisExpression" ||
  (n.type === "MemberExpression" && simple(n.object) && n.property.type === "Identifier" && !n.optional);

function lookup(name: string, env: Env | null): Slot {
  for (; env; env = env.parent) if (env.vars.has(name)) return env.vars.get(name);
  return UNSET;
}
/** Evaluate a simple() expression without side effects. */
function peek(n: any, env: Env): Slot {
  if (n.type === "Identifier") return lookup(n.name, env);
  if (n.type === "ThisExpression") return lookup("this", env);
  const o = peek(n.object, env), k = n.computed ? lookup(n.property.name, env) : n.property.name;
  if (o instanceof Arr && typeof k === "number") return o.items[k];
  if (o instanceof Obj && (typeof k === "string" || typeof k === "number")) return o.props.get(String(k));
  return UNSET;
}

export function buildView(trace: Trace, step: number): View {
  const changed = changes(trace, step), current = trace.steps[step], stack = trace.rec.stack;
  const boxes = new Map<number, Box>(), order: number[] = [], pending: HeapValue[] = [], queued = new Set<number>();
  let hiddenBoxes = 0;

  const cell = (v: Slot, into?: Box): Cell => {
    if (v === UNSET) return { text: "not set yet", type: "atom" };
    if (v instanceof Getter) return { text: "getter", type: "function" };
    if (typeof v === "number") return { text: Object.is(v, -0) ? "-0" : String(v), type: "number" };
    if (typeof v === "string") return { text: v.length > 80 ? quote(v.slice(0, 77)) + "…" : quote(v), type: "string" };
    if (!isHeap(v)) return { text: String(v), type: "atom" };
    if (v instanceof Iter) return { text: "iterator", type: "function" };
    if (v instanceof Fn && !captured(v).length) return { text: `${v.isClass ? "class" : "ƒ"} ${v.name || "anonymous"}`, type: "function" };
    if (!queued.has(v.id)) { queued.add(v.id); pending.push(v); }
    into?.children.push(v.id);
    return { text: "", type: "ref", ref: v.id };
  };
  const variable = (env: Env, name: string, into?: Box): Entry =>
    ({ name, cell: cell(env.vars.get(name)!, into), target: { owner: env.lineage, key: name }, changed: changed.has(env.lineage, name) });

  const pointers = new Map<Arr, Pointer[]>();
  const top = stack.at(-1);
  if (top) {
    for (const { object, index } of indexing(top.fn?.node ?? trace.program)) {
      const list = peek(object, top.env), at = lookup(index, top.env);
      if (!(list instanceof Arr) || typeof at !== "number" || at % 1 || at < -1 || at > list.items.length) continue;
      const known = pointers.get(list) ?? [];
      if (!known.some((p) => p.name === index)) pointers.set(list, [...known, { name: index, index: at }]);
    }
  }

  const frames = stack.map((frame, i): FrameView => {
    const entries: Entry[] = [], names = new Set<string>(), scopes: Env[] = [];
    for (let e: Env | null = frame.env; e; e = e.parent) { scopes.push(e); if (e === frame.base) break; }
    for (const env of scopes.reverse()) for (const [name, v] of env.vars) {
      if (name[0] === "\0" || v === UNSET || (name === "this" && (v === undefined || v instanceof Fn))) continue;
      // Top-level functions and classes are in the source already; listing them would only be noise.
      if (i === 0 && v instanceof Fn && !captured(v).length) continue;
      const entry = variable(env, name);
      if (names.has(name)) entries.splice(entries.findIndex((x) => x.name === name), 1, entry); // the inner one is visible
      else entries.push(entry);
      names.add(name);
    }
    return {
      name: frame.name || "Global", entries, captured: frame.fn ? captured(frame.fn).filter(([e, n]) => !(e.vars.get(n) instanceof Fn)).map(([e, n]) => variable(e, n)) : [],
      returns: current.kind === "return" && i === stack.length - 1 ? cell(current.value as Value) : null,
    };
  });

  const build = (v: HeapValue, nested = false): Box => {
    const box: Box = { id: v.id, kind: "object", title: "", entries: [], hidden: 0, pointers: [], children: [] };
    const add = (all: unknown[], make: (x: any, i: number) => Entry) => {
      box.entries = all.slice(0, MAX_ENTRIES).map(make);
      box.hidden = all.length - box.entries.length;
    };
    if (v instanceof Arr) {
      box.kind = "array";
      box.title = `Array(${v.items.length})`;
      box.pointers = pointers.get(v) ?? [];
      const rows = v.items;
      if (!nested && rows.length > 1 && rows.length <= MAX_ENTRIES && new Set(rows).size === rows.length
        && rows.every((r) => r instanceof Arr && r.items.length && r.items.every((x) => !isHeap(x)))) {
        box.kind = "grid";
        box.rows = (rows as Arr[]).map((r) => { queued.add(r.id); return build(r, true); });
        box.title = `Array(${rows.length} × ${Math.max(...(rows as Arr[]).map((r) => r.items.length))})`;
        return box;
      }
      add(v.items, (x, i) => ({ name: String(i), cell: cell(x, box), target: { owner: v, key: i }, changed: changed.has(v, i) }));
      const n = v.items as number[];
      if (!nested && n.length > 2 && n.every((x) => typeof x === "number" && x >= 0 && Number.isFinite(x)) && new Set(n).size > 2) box.max = Math.max(...n);
    } else if (v instanceof MapVal) {
      box.kind = "map";
      box.title = `Map(${v.entries.size})`;
      add([...v.entries], ([k, x]) => ({ name: "", keyCell: cell(k, box), cell: cell(x, box), target: { owner: v, key: k }, changed: changed.has(v, k) }));
    } else if (v instanceof SetVal) {
      box.kind = "set";
      box.title = `Set(${v.entries.size})`;
      add([...v.entries.keys()], (k) => ({ name: "", cell: cell(k, box), target: { owner: v, key: k }, changed: changed.has(v, k) }));
    } else if (v instanceof Fn) {
      box.kind = "function";
      box.title = `ƒ ${v.name || "anonymous"}, remembers`;
      add(captured(v), ([env, name]) => variable(env, name, box));
    } else if (v instanceof Obj) {
      box.title = v.isError ? errorText(v) : className(v) || "Object";
      const hidden = [...v.props.keys()].filter((k) => k[0] === "\0");
      add([...ownKeys(v.props), ...hidden], (k: string) => ({ name: k.replace("\0", ""), cell: cell(v.props.get(k), box), target: { owner: v, key: k }, changed: changed.has(v, k) }));
    }
    return box;
  };
  // Depth first, so that what belongs together ends up together.
  while (pending.length) {
    const v = pending.shift()!;
    if (boxes.size >= MAX_BOXES) { hiddenBoxes++; continue; }
    const rest = pending.splice(0);
    boxes.set(v.id, build(v));
    order.push(v.id);
    pending.push(...pending.splice(0), ...rest);
  }
  // A row that something else had already asked for is drawn once, inside its grid.
  for (const box of [...boxes.values()]) for (const row of box.rows ?? []) if (boxes.delete(row.id)) order.splice(order.indexOf(row.id), 1);
  return { frames, boxes, order, hiddenBoxes };
}

/** A name for a followed value, e.g. "count" or "numbers[2]". */
export function describe(stack: Frame[], target: Target): string {
  const { owner, key } = target;
  if (owner instanceof Env) return String(key);
  const label = owner instanceof Arr ? `[${key}]` : owner instanceof Obj || owner instanceof Fn ? `.${String(key).replace("\0", "")}`
    : `[${typeof key === "string" ? quote(key) : isHeap(key) ? "…" : key}]`;
  for (const f of [...stack].reverse()) for (let e: Env | null = f.env; e; e = e.parent) {
    for (const [name, v] of e.vars) if (v === owner && name[0] !== "\0") return name + label;
  }
  return (owner instanceof Arr ? "array" : owner instanceof MapVal ? "map" : owner instanceof SetVal ? "set" : owner instanceof Obj ? className(owner) || "object" : "function") + label;
}
