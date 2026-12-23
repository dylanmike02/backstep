/** Run a program once and keep its whole history. */
import type { Program } from "acorn";
import { CodeError, parse } from "./check.ts";
import { Interpreter } from "./interpreter.ts";
import { LimitReached, type Op, type Owner, Recorder, type Step } from "./recorder.ts";
import { Env, resetIds } from "./values.ts";

export { CodeError };

/** A variable, property, map entry or array slot whose history can be followed. */
export interface Target { owner: Owner; key: unknown }

export interface Trace {
  code: string;
  program: Program;
  rec: Recorder;
  steps: Step[];
  /** Set when the run was cut short, e.g. by an endless loop. */
  notice: string | null;
}

export function run(code: string, options: { maxSteps?: number; onStep?: (rec: Recorder) => void } = {}): Trace {
  resetIds();
  const program = parse(code), rec = new Recorder(options.maxSteps);
  if (options.onStep) rec.onStep = () => options.onStep!(rec);
  let notice: string | null = null;
  try {
    new Interpreter(code, rec).run(program);
  } catch (e) {
    if (!(e instanceof LimitReached)) throw e;
    notice = e.message;
  }
  return { code, program, rec, steps: rec.steps, notice };
}

/** Whether a record changed the target's value. */
export function touches(op: Op, { owner, key }: Target): boolean {
  switch (op.t) {
    case "set": return op.owner === owner && op.key === key && !(op.had && Object.is(op.old, op.now));
    case "delete": return op.owner === owner && op.key === key;
    case "clear": return op.owner === owner && op.entries.some(([k]) => k === key);
    case "splice": {
      const i = (key as number) - op.at;
      if (op.owner !== owner || i < 0) return false;
      if (op.added.length !== op.removed.length) return true; // everything from here on moved
      return i < op.added.length && !Object.is(op.added[i], op.removed[i]);
    }
  }
  return false;
}

/** Steps that begin right after the target changed, in order. */
export function history(trace: Trace, target: Target): number[] {
  const out: number[] = [];
  let pos = 0;
  trace.steps.forEach((step, i) => {
    let hit = false;
    for (; pos < step.pos; pos++) hit ||= touches(trace.rec.ops[pos], target);
    if (hit) out.push(i);
  });
  return out;
}

/** What the statement before `step` changed. */
export function changes(trace: Trace, step: number): { has(owner: Owner, key: unknown): boolean } {
  const from = step ? trace.steps[step - 1].pos : 0, to = trace.steps[step].pos;
  const ops = trace.rec.ops.slice(from, to);
  return {
    has: (owner, key) => ops.some((op) => {
      if (op.t === "splice" && op.owner === owner && op.added.length !== op.removed.length) {
        const i = (key as number) - op.at; // highlight what was inserted, not what merely moved
        return i >= 0 && i < op.added.length;
      }
      return touches(op, { owner, key });
    }),
  };
}

export const lineageOf = (env: Env): Owner => env.lineage;
