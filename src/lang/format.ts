/** Text for values, following what Node's console.log prints for small values. */
import { Arr, Fn, Getter, Iter, MapVal, Obj, SetVal, type Slot, type Value } from "./values.ts";

const isIndex = (k: string) => /^(0|[1-9]\d{0,9})$/.test(k) && +k < 2 ** 32 - 1;

/** Own public keys in JavaScript order: integer-like ascending, then insertion order. Private names start with \0. */
export function ownKeys(props: Map<string, unknown>): string[] {
  const keys = [...props.keys()].filter((k) => k[0] !== "\0");
  const index = keys.filter(isIndex);
  return index.length ? [...index.sort((a, b) => +a - +b), ...keys.filter((k) => !isIndex(k))] : keys;
}

export function quote(s: string): string {
  const q = !s.includes("'") ? "'" : !s.includes('"') ? '"' : !s.includes("`") ? "`" : "'";
  const body = s.replace(/[\\\n\t\r\b\f\v]/g, (c) =>
    ({ "\\": "\\\\", "\n": "\\n", "\t": "\\t", "\r": "\\r", "\b": "\\b", "\f": "\\f", "\v": "\\v" })[c]!);
  return q + (q === "'" ? body.replaceAll("'", "\\'") : body) + q;
}

export function className(o: Obj): string {
  for (let p = o.proto; p; p = p.proto) if (p.ctor) return p.ctor.name;
  return "";
}

export function errorText(o: Obj): string {
  const find = (key: string) => {
    for (let p: Obj | null = o; p; p = p.proto) if (p.props.has(key)) return p.props.get(key);
  };
  const name = String(find("name") ?? "Error"), message = String(find("message") ?? "");
  return message ? `${name}: ${message}` : name;
}

export function inspect(v: Slot, depth = 0, seen: Value[] = []): string {
  if (typeof v === "string") return quote(v);
  if (Object.is(v, -0)) return "-0";
  if (v === null || typeof v !== "object") return String(v);
  if (v instanceof Getter) return "[Getter]";
  if (v instanceof Fn) {
    if (v.isClass) return `[class ${v.name || "(anonymous)"}${v.superclass ? ` extends ${v.superclass.name}` : ""}]`;
    return v.name ? `[Function: ${v.name}]` : "[Function (anonymous)]";
  }
  if (v instanceof Iter) return "Object [Iterator] {}";
  if (!(v instanceof Arr || v instanceof Obj || v instanceof MapVal || v instanceof SetVal)) return "<uninitialised>";
  if (v instanceof Obj && v.isError) return depth ? `[${errorText(v)}]` : errorText(v);
  if (seen.includes(v)) return "[Circular *1]";
  const kind = v instanceof Arr ? "Array" : v instanceof MapVal ? "Map" : v instanceof SetVal ? "Set" : className(v) || "Object";
  if (depth > 2) return `[${kind}]`;
  const path = [...seen, v], show = (x: Slot) => inspect(x, depth + 1, path);
  const clip = <T>(all: T[], f: (x: T) => string) =>
    all.length > 100 ? [...all.slice(0, 100).map(f), `... ${all.length - 100} more item${all.length > 101 ? "s" : ""}`] : all.map(f);
  let parts: string[], prefix = "", open = "{", close = "}";
  if (v instanceof Arr) { parts = clip(v.items, show); open = "["; close = "]"; }
  else if (v instanceof MapVal) { parts = clip([...v.entries], ([k, x]) => `${show(k)} => ${show(x)}`); prefix = `Map(${v.entries.size}) `; }
  else if (v instanceof SetVal) { parts = clip([...v.entries.keys()], show); prefix = `Set(${v.entries.size}) `; }
  else {
    parts = ownKeys(v.props).map((k) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : quote(k)}: ${show(v.props.get(k))}`);
    if (kind !== "Object") prefix = kind + " ";
  }
  return prefix + (parts.length ? `${open} ${parts.join(", ")} ${close}` : open + close);
}

export const display = (args: Value[]) => args.map((a) => (typeof a === "string" ? a : inspect(a))).join(" ");
