import vm from "node:vm";
import { inspect } from "../src/lang/format.ts";
import type { Recorder } from "../src/lang/recorder.ts";
import { type Trace, run } from "../src/lang/trace.ts";
import { Env, Fn, Getter, type Slot, UNSET, isHeap } from "../src/lang/values.ts";

/** What a program prints, plus its uncaught error, according to real JavaScript. */
export function native(code: string): string[] {
  const out: string[] = [];
  const context = vm.createContext({});
  // The console is built inside the context so that values are formatted as that realm's own.
  const log = (text: string) => { out.push(text); };
  (context as any).log = log;
  (context as any).inspect = nodeFormat;
  vm.runInContext("globalThis.console = { log: (...a) => log(inspect(...a)) };", context);
  try {
    vm.runInContext(`"use strict"; {${code}\n}`, context, { timeout: 5000 });
  } catch (e: any) {
    out.push(e !== null && typeof e === "object" && "message" in e ? `! ${String(e)}` : `! Uncaught ${nodeInspect(e)}`);
  }
  return out;
}
import { formatWithOptions, inspect as nodeInspect } from "node:util";
const nodeFormat = (...args: unknown[]) =>
  formatWithOptions({ breakLength: Infinity, compact: true }, ...(args.length && typeof args[0] === "string" ? ["%s", ...args] : args));

export function ours(code: string): string[] {
  const t = run(code), out = t.rec.output.map((l) => l.text), last = t.steps.at(-1)!;
  if (t.notice) out.push(`! ${t.notice}`);
  else if (last.kind === "error") out.push(`! ${last.value}`);
  return out;
}

/** Everything a viewer could see at the current moment, as one string. */
export function dump(rec: Recorder): string {
  const seen = new Set<object>(), lines: string[] = [];
  const ref = (v: Slot): string => {
    if (v === UNSET) return "?";
    if (v instanceof Getter) return "getter";
    if (!isHeap(v)) return inspect(v);
    visit(v);
    return "@" + v.id;
  };
  const visit = (v: any): void => {
    if (seen.has(v)) return;
    seen.add(v);
    const parts = v.items ? v.items.map(ref) : [...(v.entries ?? v.props ?? [])].map(([k, x]: any) => `${ref(k)}=${ref(x)}`);
    if (v instanceof Fn && v.env) scope(v.env);
    lines.push(`${v.id}:${parts.join()}`);
  };
  const scope = (e: Env | null): void => {
    for (; e; e = e.parent) {
      if (seen.has(e)) return;
      seen.add(e);
      lines.push([...e.vars].map(([k, v]) => `${k}=${ref(v)}`).join());
    }
  };
  for (const f of rec.stack) { lines.push(f.name); scope(f.env); }
  return [...lines, ...rec.output.map((l) => l.text)].join("\n");
}

export type { Trace };
