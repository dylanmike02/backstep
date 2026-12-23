/** The part of the standard library that programs can use. */
import { display, inspect, ownKeys } from "./format.ts";
import type { Interpreter } from "./interpreter.ts";
import { Arr, Fn, Iter, MapVal, type Native, Obj, SetVal, type Value, isObject } from "./values.ts";

type Table = Record<string, Native>;

function native(name: string, f: Native): Fn {
  const fn = new Fn(name);
  fn.native = f;
  return fn;
}

const arr = (it: Interpreter, v: Value): Arr => {
  if (v instanceof Arr) return v;
  throw it.error("TypeError", `${inspect(v)} is not an array`);
};
/** Array positions as slice(), splice() etc. read them: negative counts from the end. */
function position(it: Interpreter, v: Value, length: number, missing: number): number {
  if (v === undefined) return missing;
  const n = Math.trunc(it.toNumber(v)) || 0;
  return n < 0 ? Math.max(0, length + n) : Math.min(n, length);
}
function reducer(it: Interpreter, a: Arr, args: Value[], order: number[]): Value {
  const f = it.callback(args[0]);
  let i = 0, acc = args[1];
  if (args.length < 2) {
    if (!order.length) throw it.error("TypeError", "Reduce of empty array with no initial value");
    acc = a.items[order[i++]];
  }
  for (; i < order.length; i++) acc = f(acc, a.items[order[i]], order[i], a);
  return acc;
}
function sorted(it: Interpreter, a: Arr, by: Value): Value[] {
  if (by !== undefined) {
    const f = it.callback(by);
    return [...a.items].sort((x, y) => it.toNumber(f(x, y)));
  }
  const keyed = a.items.filter((v) => v !== undefined).map((v) => [it.toText(v), v] as const);
  keyed.sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  return [...keyed.map(([, v]) => v), ...a.items.filter((v) => v === undefined)];
}
function flat(it: Interpreter, items: Value[], depth: number, out: Value[] = []): Value[] {
  for (const v of items) {
    if (v instanceof Arr && depth >= 1) flat(it, v.items, depth - 1, out);
    else out.push(v);
    it.checkSize(out.length);
  }
  return out;
}
const search = (pick: (a: Arr, f: (i: number) => boolean) => Value): Native => (it, self, args) => {
  const a = arr(it, self), f = it.callback(args[0]);
  return pick(a, (i) => !!f(a.items[i], i, a));
};
const upward = (a: Arr, hit: (i: number) => boolean) => { for (let i = 0; i < a.items.length; i++) if (hit(i)) return i; return -1; };
const downward = (a: Arr, hit: (i: number) => boolean) => { for (let i = a.items.length - 1; i >= 0; i--) if (hit(i)) return i; return -1; };

const ARRAY: Table = {
  push: (it, self, args) => {
    const a = arr(it, self);
    it.checkSize(a.items.length + args.length);
    it.rec.splice(a, a.items.length, 0, args);
    return a.items.length;
  },
  pop: (it, self) => { const a = arr(it, self); return a.items.length ? it.rec.splice(a, a.items.length - 1, 1, [])[0] : undefined; },
  shift: (it, self) => { const a = arr(it, self); return a.items.length ? it.rec.splice(a, 0, 1, [])[0] : undefined; },
  unshift: (it, self, args) => { const a = arr(it, self); it.rec.splice(a, 0, 0, args); return a.items.length; },
  splice: (it, self, args) => {
    const a = arr(it, self), at = position(it, args[0], a.items.length, 0);
    const count = args.length === 0 ? 0 : args.length === 1 ? Infinity : Math.trunc(it.toNumber(args[1])) || 0;
    return new Arr(it.rec.splice(a, at, Math.max(0, Math.min(count, a.items.length - at)), args.slice(2)));
  },
  slice: (it, self, args) => {
    const items = arr(it, self).items;
    return new Arr(items.slice(position(it, args[0], items.length, 0), position(it, args[1], items.length, items.length)));
  },
  concat: (it, self, args) => {
    const out = [...arr(it, self).items];
    for (const v of args) if (v instanceof Arr) for (const x of v.items) out.push(x); else out.push(v);
    it.checkSize(out.length);
    return new Arr(out);
  },
  join: (it, self, args) => it.joinArray(arr(it, self), args[0] === undefined ? "," : it.toText(args[0]), []),
  toString: (it: Interpreter, self: Value) => it.toText(self),
  reverse: (it, self) => { const a = arr(it, self); it.rec.splice(a, 0, a.items.length, [...a.items].reverse()); return a; },
  sort: (it, self, args) => { const a = arr(it, self), s = sorted(it, a, args[0]); it.rec.splice(a, 0, a.items.length, s); return a; },
  toReversed: (it, self) => new Arr([...arr(it, self).items].reverse()),
  toSorted: (it, self, args) => new Arr(sorted(it, arr(it, self), args[0])),
  fill: (it, self, args) => {
    const a = arr(it, self), n = a.items.length, from = position(it, args[1], n, 0), to = position(it, args[2], n, n);
    if (to > from) it.rec.splice(a, from, to - from, Array(to - from).fill(args[0]));
    return a;
  },
  indexOf: (it, self, args) => { const i = arr(it, self).items; return i.indexOf(args[0], position(it, args[1], i.length, 0)); },
  lastIndexOf: (it, self, args) => arr(it, self).items.lastIndexOf(args[0]),
  includes: (it, self, args) => { const i = arr(it, self).items; return i.includes(args[0], position(it, args[1], i.length, 0)); },
  at: (it, self, args) => arr(it, self).items.at(it.toNumber(args[0])),
  forEach: (it, self, args) => {
    const a = arr(it, self), f = it.callback(args[0]), n = a.items.length;
    for (let i = 0; i < n && i < a.items.length; i++) f(a.items[i], i, a);
    return undefined;
  },
  map: (it, self, args) => {
    const a = arr(it, self), f = it.callback(args[0]), out: Value[] = [], n = a.items.length;
    for (let i = 0; i < n; i++) out.push(f(a.items[i], i, a));
    return new Arr(out);
  },
  filter: (it, self, args) => {
    const a = arr(it, self), f = it.callback(args[0]), out: Value[] = [], n = a.items.length;
    for (let i = 0; i < n && i < a.items.length; i++) { const v = a.items[i]; if (f(v, i, a)) out.push(v); }
    return new Arr(out);
  },
  flatMap: (it, self, args) => {
    const a = arr(it, self), f = it.callback(args[0]);
    return new Arr(flat(it, a.items.map((v, i) => f(v, i, a)), 1));
  },
  flat: (it, self, args) => new Arr(flat(it, arr(it, self).items, args[0] === undefined ? 1 : it.toNumber(args[0]))),
  reduce: (it, self, args) => { const a = arr(it, self); return reducer(it, a, args, a.items.map((_, i) => i)); },
  reduceRight: (it, self, args) => { const a = arr(it, self); return reducer(it, a, args, a.items.map((_, i) => i).reverse()); },
  some: search((a, f) => upward(a, f) >= 0),
  every: search((a, f) => upward(a, (i) => !f(i)) < 0),
  find: search((a, f) => { const i = upward(a, f); return i < 0 ? undefined : a.items[i]; }),
  findIndex: search(upward),
  findLast: search((a, f) => { const i = downward(a, f); return i < 0 ? undefined : a.items[i]; }),
  findLastIndex: search(downward),
  keys: (it, self) => new Iter(arr(it, self).items.keys()),
  values: (it, self) => new Iter(arr(it, self).items.values()),
  entries: (it, self) => new Iter(pairs(arr(it, self).items.entries())),
};

function* pairs(source: Iterable<[Value, Value]>): Generator<Value> {
  for (const [k, v] of source) yield new Arr([k, v]);
}

/** String methods that take and return plain values run on the host string. */
const STRING: Table = {};
for (const name of ["charAt", "charCodeAt", "codePointAt", "at", "slice", "substring", "substr", "indexOf", "lastIndexOf", "includes",
  "startsWith", "endsWith", "toUpperCase", "toLowerCase", "trim", "trimStart", "trimEnd", "padStart", "padEnd", "repeat", "split",
  "concat", "replace", "replaceAll", "localeCompare", "toString", "valueOf", "normalize"]) {
  STRING[name] = (it, self, args) => {
    const s = it.toText(self);
    if (args.some((a) => a instanceof Fn)) throw it.error("TypeError", `Functions as arguments to ${name}() aren't supported yet`);
    const plain = args.map((a) => it.toPrimitive(a, "string"));
    if (name === "repeat") it.checkSize(s.length * (it.toNumber(args[0]) || 0), "string");
    if (name.startsWith("pad")) it.checkSize(it.toNumber(args[0]) || 0, "string");
    if (name.startsWith("replace")) it.checkSize(s.length * Math.max(1, String(plain[1]).length), "string");
    let result: any;
    try { result = (s as any)[name](...plain); } catch (e: any) { throw it.error(e.name, e.message); }
    if (!Array.isArray(result)) return result;
    it.checkSize(result.length);
    return new Arr(result);
  };
}

const NUMBER: Table = {};
for (const name of ["toFixed", "toPrecision", "toString", "toLocaleString", "valueOf"]) {
  NUMBER[name] = (it, self, args) => {
    // A fixed locale keeps shared links showing the same output everywhere.
    const plain = name === "toLocaleString" ? ["en-US"] : args.map((a) => it.toPrimitive(a));
    try { return (self as any)[name](...plain); } catch (e: any) { throw it.error(e.name, e.message); }
  };
}

const each: Native = (it, self, args) => {
  const f = it.callback(args[0]);
  for (const [k, v] of (self as MapVal).entries) f(v, k, self);
  return undefined;
};
const guard = (cls: typeof MapVal | typeof SetVal, table: Table): Table => Object.fromEntries(Object.entries(table).map(([k, f]) =>
  [k, (it, self, args) => {
    if (!(self instanceof cls)) throw it.error("TypeError", `Method ${cls === MapVal ? "Map" : "Set"}.prototype.${k} called on incompatible receiver ${inspect(self)}`);
    return f(it, self, args);
  }]));
/** Maps treat -0 and 0 as one key. */
const mapKey = (v: Value) => (v === 0 ? 0 : v);
const MAP = guard(MapVal, {
  get: (_, self, [k]) => (self as MapVal).entries.get(k),
  has: (_, self, [k]) => (self as MapVal).entries.has(k),
  set: (it, self, [k, v]) => { it.rec.set(self as MapVal, (self as MapVal).entries, mapKey(k), v); return self; },
  delete: (it, self, [k]) => it.rec.delete(self as MapVal, (self as MapVal).entries, k),
  clear: (it, self) => { it.rec.clear(self as MapVal, (self as MapVal).entries); return undefined; },
  forEach: each,
  keys: (_, self) => new Iter((self as MapVal).entries.keys()),
  values: (_, self) => new Iter((self as MapVal).entries.values()),
  entries: (_, self) => new Iter(pairs((self as MapVal).entries)),
});
const SET = guard(SetVal, {
  has: (_, self, [k]) => (self as SetVal).entries.has(k),
  add: (it, self, [k]) => {
    const s = self as SetVal;
    if (!s.entries.has(k)) it.rec.set(s, s.entries, mapKey(k), mapKey(k));
    return self;
  },
  delete: (it, self, [k]) => it.rec.delete(self as SetVal, (self as SetVal).entries, k),
  clear: (it, self) => { it.rec.clear(self as SetVal, (self as SetVal).entries); return undefined; },
  forEach: each,
  keys: (_, self) => new Iter((self as SetVal).entries.keys()),
  values: (_, self) => new Iter((self as SetVal).entries.keys()),
  entries: (_, self) => new Iter(pairs((self as SetVal).entries)),
});

const ITER: Table = {
  next: (it, self) => {
    const r = (self as Iter).source.next(), o = new Obj(it.objectProto);
    o.props.set("value", r.done ? undefined : r.value);
    o.props.set("done", !!r.done);
    return o;
  },
};

const FUNCTION: Table = {
  call: (it, self, [t, ...args]) => it.call(self as Fn, t, args),
  apply: (it, self, [t, list]) => it.call(self as Fn, t, list === undefined || list === null ? [] : [...arr(it, list).items]),
  bind: (_, self, [t, ...bound]) => native(`bound ${(self as Fn).name}`, (it, __, args) => it.call(self as Fn, t, [...bound, ...args])),
  toString: (it: Interpreter, self: Value) => it.toText(self),
};
const OBJECT: Table = {
  hasOwnProperty: (it: Interpreter, self: Value, [k]: Value[]) => (self as Obj).props.has(it.toKey(k)),
  toString: () => "[object Object]",
  valueOf: (_: Interpreter, self: Value) => self,
};

const compile = (t: Table) => new Map(Object.entries(t).map(([k, f]) => [k, native(k, f)]));
const METHODS = { arr: compile(ARRAY), str: compile(STRING), num: compile(NUMBER), map: compile(MAP), set: compile(SET),
  iter: compile(ITER), fn: compile(FUNCTION), obj: compile(OBJECT), none: new Map<string, Fn>() };

export function methodsOf(v: Value): Map<string, Fn> {
  if (v instanceof Arr) return METHODS.arr;
  if (typeof v === "string") return METHODS.str;
  if (typeof v === "number" || typeof v === "boolean") return METHODS.num;
  if (v instanceof MapVal) return METHODS.map;
  if (v instanceof SetVal) return METHODS.set;
  if (v instanceof Iter) return METHODS.iter;
  if (v instanceof Fn) return METHODS.fn;
  return v instanceof Obj ? METHODS.obj : METHODS.none;
}

/* ---------- saying "not yet" instead of pretending something does not exist ---------- */

const HOST = [[Arr, Array.prototype, "Array"], [MapVal, Map.prototype, "Map"], [SetVal, Set.prototype, "Set"], [Fn, Function.prototype, "Function"],
  [Obj, Object.prototype, "Object"]] as const;
export function unsupportedMethod(v: Value, key: string): string | null {
  if (key === "constructor") return null;
  if (v instanceof Fn && v.native && key in ((globalThis as any)[v.name] ?? {})) return `${v.name}.${key}() isn't supported yet`;
  for (const [cls, proto, name] of HOST) if (v instanceof cls) return key in proto ? `${name}.prototype.${key}() isn't supported yet` : null;
  if (typeof v === "string" && key in String.prototype) return `String.prototype.${key}() isn't supported yet`;
  return null;
}
const MISSING = new Set(`Date RegExp Promise Symbol Proxy Reflect WeakMap WeakSet WeakRef BigInt Intl setTimeout setInterval clearTimeout
clearInterval queueMicrotask requestAnimationFrame fetch document window globalThis process require module structuredClone performance alert
prompt eval Function arguments localStorage Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array Float32Array Float64Array
ArrayBuffer`.split(/\s+/));
export const unsupportedGlobal = (name: string) => (MISSING.has(name) ? `${name} isn't supported yet` : null);

/* ---------- globals ---------- */

function namespace(name: string, table: Table, constants: Record<string, Value> = {}): Fn {
  const ns = new Fn(name);
  for (const [k, f] of Object.entries(table)) ns.props.set(k, native(k, f));
  for (const [k, v] of Object.entries(constants)) ns.props.set(k, v);
  return ns;
}

function fromJson(it: Interpreter, v: any): Value {
  if (Array.isArray(v)) return new Arr(v.map((x) => fromJson(it, x)));
  if (v === null || typeof v !== "object") return v;
  const o = new Obj(it.objectProto);
  for (const k of Object.keys(v)) o.props.set(k, fromJson(it, v[k]));
  return o;
}
function toJson(it: Interpreter, v: Value, path: Value[]): unknown {
  if (!isObject(v) || v instanceof Fn) return v instanceof Fn ? undefined : v;
  if (path.includes(v)) throw it.error("TypeError", "Converting circular structure to JSON");
  const next = [...path, v];
  if (v instanceof Arr) return v.items.map((x) => toJson(it, x, next));
  if (!(v instanceof Obj)) return {};
  const custom = it.lookupProp(v, "toJSON", v);
  if (custom instanceof Fn) return toJson(it, it.call(custom, v, []), next);
  // A null prototype and defineProperty keep keys such as __proto__ ordinary.
  const out = Object.create(null);
  for (const k of ownKeys(v.props)) out[k] = toJson(it, it.get(v, k), next);
  return out;
}

export function globals(): { values: Map<string, Value>; errors: Map<string, Fn> } {
  const math: Table = {};
  for (const k of Object.getOwnPropertyNames(Math)) {
    if (typeof (Math as any)[k] === "function") math[k] = (it, _, args) => (Math as any)[k](...args.map((a) => it.toNumber(a)));
  }
  math.random = (it) => it.random();
  const { E, PI, LN2, LN10, LOG2E, LOG10E, SQRT2, SQRT1_2 } = Math;
  const Math_ = namespace("Math", math, { E, PI, LN2, LN10, LOG2E, LOG10E, SQRT2, SQRT1_2 });

  const print: Native = (it, _, args) => { it.rec.print(display(args)); return undefined; };
  const console_ = namespace("console", { log: print, info: print, debug: print, warn: print,
    error: (it, _, args) => { it.rec.print(display(args), "error"); return undefined; } });

  const list = (it: Interpreter, v: Value) => (v === null || v === undefined
    ? (() => { throw it.error("TypeError", "Cannot convert undefined or null to object"); })() : it.keysOf(v));
  const Object_ = namespace("Object", {
    keys: (it, _, [o]) => new Arr(list(it, o)),
    values: (it, _, [o]) => new Arr(list(it, o).map((k) => it.get(o, k))),
    entries: (it, _, [o]) => new Arr(list(it, o).map((k) => new Arr([k, it.get(o, k)]))),
    fromEntries: (it, _, [from]) => {
      const o = new Obj(it.objectProto);
      for (const e of it.values(from)) o.props.set(it.toKey(it.get(e, 0)), it.get(e, 1));
      return o;
    },
    assign: (it, _, [to, ...from]) => {
      if (!(to instanceof Obj)) throw it.error("TypeError", "Object.assign() here needs a plain object as its target");
      for (const f of from) for (const k of it.keysOf(f)) it.rec.set(to, to.props, k, it.get(f, k));
      return to;
    },
    is: (_, __, [a, b]) => Object.is(a, b),
    hasOwn: (it, _, [o, k]) => it.keysOf(o).includes(it.toKey(k)),
  });
  Object_.proto = new Obj(null);
  Object_.native = (it, _, [v]) => (isObject(v) ? v : new Obj(it.objectProto));
  Object_.construct = (it, args) => Object_.native!(it, undefined, args);

  const Array_ = namespace("Array", {
    isArray: (_, __, [v]) => v instanceof Arr,
    of: (_, __, args) => new Arr(args),
    from: (it, _, [source, f]) => {
      let items: Value[];
      if (source instanceof Obj) {
        const n = Math.max(0, Math.trunc(it.toNumber(it.get(source, "length"))) || 0);
        it.checkSize(n);
        items = Array.from({ length: n }, (_x, i) => it.get(source, i));
      } else {
        items = typeof source === "number" || typeof source === "boolean" || source instanceof Fn ? [] : [...it.values(source)];
      }
      if (f === undefined) return new Arr(items);
      const g = it.callback(f);
      return new Arr(items.map((v, i) => g(v, i)));
    },
  });
  Array_.native = (it, _, args) => {
    if (args.length !== 1 || typeof args[0] !== "number") return new Arr(args);
    const n = args[0];
    if (n < 0 || n % 1 || n >= 2 ** 32) throw it.error("RangeError", "Invalid array length");
    it.checkSize(n);
    return new Arr(Array(n).fill(undefined));
  };
  Array_.construct = (it, args) => Array_.native!(it, undefined, args);

  const Number_ = namespace("Number", {
    isInteger: (_, __, [v]) => Number.isInteger(v), isSafeInteger: (_, __, [v]) => Number.isSafeInteger(v),
    isFinite: (_, __, [v]) => Number.isFinite(v), isNaN: (_, __, [v]) => Number.isNaN(v),
    parseInt: (it, _, [s, r]) => parseInt(it.toText(s), it.toNumber(r)), parseFloat: (it, _, [s]) => parseFloat(it.toText(s)),
  }, { MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER, MIN_SAFE_INTEGER: Number.MIN_SAFE_INTEGER, MAX_VALUE: Number.MAX_VALUE,
    MIN_VALUE: Number.MIN_VALUE, EPSILON: Number.EPSILON, POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, NaN });
  Number_.native = (it, _, args) => (args.length ? it.toNumber(args[0]) : 0);
  const String_ = namespace("String", { fromCharCode: (it, _, args) => String.fromCharCode(...args.map((a) => it.toNumber(a))) });
  String_.native = (it, _, args) => (args.length ? it.toText(args[0]) : "");
  const Boolean_ = native("Boolean", (_, __, [v]) => !!v);

  const needsNew = (name: string): Native => (it) => { throw it.error("TypeError", `Constructor ${name} requires 'new'`); };
  const Map_ = native("Map", needsNew("Map"));
  Map_.construct = (it, [from]) => {
    const m = new MapVal();
    if (from !== undefined && from !== null) for (const e of it.values(from)) {
      if (!isObject(e)) throw it.error("TypeError", `Iterator value ${it.toText(e)} is not an entry object`);
      m.entries.set(mapKey(it.get(e, 0)), it.get(e, 1));
    }
    return m;
  };
  const Set_ = native("Set", needsNew("Set"));
  Set_.construct = (it, [from]) => {
    const s = new SetVal();
    if (from !== undefined && from !== null) for (const v of it.values(from)) s.entries.set(mapKey(v), mapKey(v));
    return s;
  };

  const errors = new Map<string, Fn>();
  for (const name of ["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError"]) {
    const cls = new Fn(name), base = errors.get("Error");
    cls.proto = new Obj(base?.proto ?? Object_.proto);
    cls.proto.ctor = cls;
    cls.proto.props.set("name", name);
    cls.proto.props.set("message", "");
    cls.construct = (it, [message]) => it.error(name, message === undefined ? "" : it.toText(message)).value;
    cls.native = (it, _, args) => cls.construct!(it, args);
    errors.set(name, cls);
  }

  const JSON_ = namespace("JSON", {
    stringify: (it, _, [v, replacer, indent]) => {
      if (isObject(replacer)) throw it.error("TypeError", "A replacer in JSON.stringify() isn't supported yet");
      return JSON.stringify(toJson(it, v, []), null, indent as any);
    },
    parse: (it, _, [s]) => {
      try { return fromJson(it, JSON.parse(it.toText(s))); } catch (e: any) { throw it.error("SyntaxError", e.message); }
    },
  });

  return {
    errors,
    values: new Map<string, Value>([
      ["undefined", undefined], ["NaN", NaN], ["Infinity", Infinity], ["Math", Math_], ["console", console_], ["Object", Object_],
      ["Array", Array_], ["Number", Number_], ["String", String_], ["Boolean", Boolean_], ["Map", Map_], ["Set", Set_], ["JSON", JSON_],
      ["parseInt", Number_.props.get("parseInt") as Fn], ["parseFloat", Number_.props.get("parseFloat") as Fn],
      ["isNaN", native("isNaN", (it, _, [v]) => isNaN(it.toNumber(v)))], ["isFinite", native("isFinite", (it, _, [v]) => isFinite(it.toNumber(v)))],
      ...errors,
    ]),
  };
}
