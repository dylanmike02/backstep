/**
 * The history of one run.
 *
 * Every change to program state goes through this class, which performs it and writes down
 * how to undo it. Moving through time applies or reverts those records on the very objects
 * the program used, so any moment can be shown without storing snapshots.
 */
import type { Node } from "acorn";
import { type Env, type Frame, type Value, type Arr } from "./values.ts";

/** What a record belongs to: a scope lineage, or a heap value. */
export type Owner = object;

export type Op =
  | { t: "set"; owner: Owner; map: Map<any, any>; key: any; had: boolean; old: any; now: any }
  | { t: "delete"; owner: Owner; map: Map<any, any>; key: any; old: any; at: number }
  | { t: "clear"; owner: Owner; map: Map<any, any>; entries: [any, any][] }
  | { t: "splice"; owner: Arr; at: number; removed: Value[]; added: Value[] }
  | { t: "push" | "pop"; frame: Frame }
  | { t: "scope"; frame: Frame; old: Env; now: Env }
  | { t: "print"; line: Line };

export interface Line { text: string; step: number; kind: "log" | "error" }

export interface Step {
  /** Source range about to run. */
  node: Node;
  kind: "run" | "return" | "error" | "end";
  /** Number of records applied when this step begins. */
  pos: number;
  depth: number;
  /** For "return" steps, the value being returned. */
  value?: Value;
}

export class LimitReached extends Error {}

export const MAX_STEPS = 100_000;
const MAX_WEIGHT = 5_000_000; // recorded values, a proxy for memory

/** splice() without passing huge argument lists. */
export function spliceInto<T>(target: T[], at: number, remove: number, add: readonly T[]): void {
  if (add.length < 1000) { target.splice(at, remove, ...add); return; }
  const tail = target.slice(at + remove);
  target.length = at;
  for (const v of add) target.push(v);
  for (const v of tail) target.push(v);
}

export class Recorder {
  readonly stack: Frame[] = [];
  readonly output: Line[] = [];
  readonly ops: Op[] = [];
  readonly steps: Step[] = [];
  /** How many of `ops` are currently applied. */
  pos = 0;
  onStep: (() => void) | null = null;
  readonly maxSteps: number;
  private weight = 0;

  constructor(maxSteps = MAX_STEPS) { this.maxSteps = maxSteps; }

  /* ---------- recording ---------- */

  step(node: Node, kind: Step["kind"] = "run", value?: Value): void {
    if (kind !== "end" && kind !== "error" && this.steps.length >= this.maxSteps) {
      throw new LimitReached(`Stopped after ${this.maxSteps.toLocaleString("en-US")} steps`);
    }
    this.steps.push({ node, kind, pos: this.ops.length, depth: this.stack.length, value });
    this.onStep?.();
  }

  private record(op: Op, weight = 1): void {
    this.weight += weight;
    if (this.weight > MAX_WEIGHT) throw new LimitReached("Stopped: this program changes too much data to record");
    this.ops.push(op);
    redo(op, this);
    this.pos = this.ops.length;
  }
  /** Drop a record whose change never happened because the host ran out of stack. */
  discardPartial(): void { this.ops.length = this.pos; }

  set(owner: Owner, map: Map<any, any>, key: any, now: any): void {
    this.record({ t: "set", owner, map, key, had: map.has(key), old: map.get(key), now });
  }
  delete(owner: Owner, map: Map<any, any>, key: any): boolean {
    if (!map.has(key)) return false;
    let at = 0;
    for (const k of map.keys()) { if (Object.is(k, key) || k === key) break; at++; }
    this.record({ t: "delete", owner, map, key, old: map.get(key), at });
    return true;
  }
  clear(owner: Owner, map: Map<any, any>): void {
    if (map.size) this.record({ t: "clear", owner, map, entries: [...map] }, map.size);
  }
  splice(arr: Arr, at: number, remove: number, added: Value[]): Value[] {
    const removed = arr.items.slice(at, at + remove);
    if (removed.length || added.length) {
      this.record({ t: "splice", owner: arr, at, removed, added }, 1 + removed.length + added.length);
    }
    return removed;
  }
  push(frame: Frame): void { this.record({ t: "push", frame }); }
  pop(): void { this.record({ t: "pop", frame: this.stack.at(-1)! }); }
  scope(now: Env): void {
    const frame = this.stack.at(-1)!;
    this.record({ t: "scope", frame, old: frame.env, now });
  }
  print(text: string, kind: Line["kind"] = "log"): void {
    this.record({ t: "print", line: { text, kind, step: Math.max(0, this.steps.length - 1) } });
  }

  /* ---------- time travel ---------- */

  seek(step: number): void {
    const target = this.steps[step].pos;
    while (this.pos < target) redo(this.ops[this.pos++], this);
    while (this.pos > target) undo(this.ops[--this.pos], this);
  }
}

function redo(op: Op, r: Recorder): void {
  switch (op.t) {
    case "set": op.map.set(op.key, op.now); break;
    case "delete": op.map.delete(op.key); break;
    case "clear": op.map.clear(); break;
    case "splice": spliceInto(op.owner.items, op.at, op.removed.length, op.added); break;
    case "push": r.stack.push(op.frame); break;
    case "pop": r.stack.pop(); break;
    case "scope": op.frame.env = op.now; break;
    case "print": r.output.push(op.line); break;
  }
}

function undo(op: Op, r: Recorder): void {
  switch (op.t) {
    case "set": op.had ? op.map.set(op.key, op.old) : op.map.delete(op.key); break;
    case "delete": {
      // Maps remember insertion order, so put the entry back where it was.
      const tail = [...op.map].slice(op.at);
      for (const [k] of tail) op.map.delete(k);
      op.map.set(op.key, op.old);
      for (const [k, v] of tail) op.map.set(k, v);
      break;
    }
    case "clear": for (const [k, v] of op.entries) op.map.set(k, v); break;
    case "splice": spliceInto(op.owner.items, op.at, op.added.length, op.removed); break;
    case "push": r.stack.pop(); break;
    case "pop": r.stack.push(op.frame); break;
    case "scope": op.frame.env = op.old; break;
    case "print": r.output.pop(); break;
  }
}
