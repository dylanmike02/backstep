import assert from "node:assert/strict";
import { test } from "node:test";
import { CodeError, changes, history, run } from "../src/lang/trace.ts";
import { type Arr, UNSET } from "../src/lang/values.ts";
import { EXAMPLES } from "../src/examples.ts";
import { dump } from "./helpers.ts";

const TRICKY = `
const m = new Map([["a", 1], ["b", 2], ["c", 3]]); m.delete("b"); m.set("b", 4); m.delete("a"); m.clear(); m.set("z", 1);
const s = new Set([1, 2, 3]); s.delete(2); s.add(2); const o = { x: 1, y: 2, z: 3 }; delete o.y; o.y = 5;
const a = [3, 1, 2]; a.sort(); a.splice(1, 1, 7, 8, 9); a.length = 2; a[5] = 1; a.reverse(); a.shift(); a.unshift(4, 5);
const fs = []; for (let i = 0; i < 3; i++) { fs.push(() => i++); fs[i](); }
class A { #p = 1; bump() { this.#p++; return this; } } class B extends A { constructor() { super(); this.q = [1]; } } new B().bump().bump();
function f(n) { let t = n; { let t = n * 2; if (!n) throw new Error("e"); f(n - 1); } } try { f(3); } catch (e) { console.log(e.message); } finally { console.log("done"); }
label: for (const x of [1, 2]) { switch (x) { case 1: continue label; default: break label; } }
f(2);`;

for (const [name, code] of [["tricky", TRICKY], ...EXAMPLES.map((e) => [e.name, e.code])]) {
  test(`any moment can be revisited exactly: ${name}`, () => {
    const live: string[] = [], budget = 1500; // long programs are checked on their first steps
    const trace = run(code, { maxSteps: budget, onStep: (rec) => live.push(dump(rec)) });
    assert.equal(live.length, trace.steps.length);
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const order = [...live.keys()].reverse();
    for (let i = 0; i < 300; i++) order.push(Math.floor(random() * live.length));
    for (const i of order) {
      trace.rec.seek(i);
      assert.equal(dump(trace.rec), live[i], `step ${i}`);
    }
  });
}

const line = (code: string, start: number) => code.slice(0, start).split("\n").length;

test("history finds every change of a variable, across loop iterations", () => {
  const code = "let sum = 0;\nfor (let i = 0; i < 3; i++) {\n  sum += i;\n}\nsum = sum;\n";
  const t = run(code), env = t.rec.stack[0].env;
  const at = history(t, { owner: env.lineage, key: "sum" });
  assert.deepEqual(at.map((s) => { t.rec.seek(s); return env.vars.get("sum"); }), [0, 1, 3]); // adding 0 is no change
});

test("history follows an array slot through swaps and shifts", () => {
  const t = run("const a = [1, 2, 3];\n[a[0], a[2]] = [a[2], a[0]];\na[1] = 2;\na.shift();\na.push(9);");
  const a = t.rec.stack[0].env.vars.get("a") as Arr;
  const lines = (key: number) => history(t, { owner: a, key }).map((s) => line(t.code, t.steps[s - 1].node.start));
  assert.deepEqual(lines(0), [2, 4]);
  assert.deepEqual(lines(1), [4]);
});

test("changes reports what the previous statement did", () => {
  const t = run("const a = [1, 2];\na.push(3);\na[0] = 5;\n");
  t.rec.seek(2);
  const a = t.rec.stack[0].env.vars.get("a") as Arr, c = changes(t, 2);
  assert.deepEqual([0, 1, 2].map((i) => c.has(a, i)), [false, false, true]);
  assert.deepEqual([0, 1, 2].map((i) => changes(t, 3).has(a, i)), [true, false, false]);
});

test("an uncaught error can be inspected where it happened", () => {
  const t = run("function f(n) { const inner = n; { let deep = 1; null.x; } }\nf(4);"), last = t.steps.at(-1)!;
  t.rec.seek(t.steps.length - 1);
  assert.equal(last.kind, "error");
  assert.equal(t.code.slice(last.node.start, last.node.end), "null.x");
  assert.deepEqual(t.rec.stack.map((f) => f.name), ["", "f"]);
  assert.equal(t.rec.stack[1].env.vars.get("deep"), 1);
});

test("endless programs stop with their history intact", () => {
  for (const code of ["let i = 0; while (true) i++;", "for (;;);", "for (;;) {}", "do {} while (true)", "const f = () => f(); f();", "let a = [1]; for (const x of a) a.push(x);"]) {
    const t = run(code, { maxSteps: 2000 });
    assert.ok(t.notice || t.steps.at(-1)!.kind === "error", code);
    t.rec.seek(0);
    t.rec.seek(t.steps.length - 1);
  }
  assert.match(run("Array(1e9)").notice!, /too large/);
  assert.match(run("'x'.repeat(1e9)").notice!, /too large/);
  assert.match(run("let s = 'x'; while (true) s += s;").notice!, /too large/);
  assert.match(run("const a = Array(50000).fill(1); while (true) a.reverse();").notice!, /too much/);
});

test("recursion is limited before the host's own stack is", () => {
  const t = run("let n = 0; const f = (x) => { n++; return [1].map(() => { if (x) { { return 1 + (0 || f(x)); } } }); }; try { f(1); } catch (e) { console.log(e.name, e.message, n > 100); }");
  assert.equal(t.rec.output[0].text, "RangeError Maximum call stack size exceeded true");
});

test("the recursion limit is explained when it ends a program", () => {
  const t = run("const f = (n) => n && 1 + f(n - 1); console.log(f(300)); f(5000);");
  assert.equal(t.rec.output[0].text, "300");
  assert.match(t.notice!, /400 nested calls/);
});

test("deep data that overflows the host's stack still leaves a usable history", () => {
  const t = run("let list = null; for (let i = 0; i < 9000; i++) list = { list }; JSON.stringify(list);", { maxSteps: 40000 });
  assert.match(t.notice!, /nested too deeply/);
  const length = () => { let n = 0; for (let o: any = t.rec.stack[0].env.vars.get("list"); o?.props; o = o.props.get("list")) n++; return n; };
  assert.equal(length(), 9000);
  t.rec.seek(0);
  assert.equal(length(), 0);
  t.rec.seek(t.steps.length - 1);
  assert.equal(length(), 9000);
});

test("unsupported features are named, not misreported", () => {
  for (const [code, message] of [["async function f() {}", /async/], ["/a/.test('a')", /regular expression/i], ["function* g() {}", /generator/], ["import x from 'y'", /import/]] as const) {
    assert.throws(() => run(code), (e: any) => e instanceof CodeError && message.test(e.message) && e.end > e.start, code);
  }
  assert.throws(() => run("let a = ;"), CodeError);
  assert.match(run("new Date()").notice!, /Date isn't supported/);
  assert.match(run("[1].copyWithin(0)").notice!, /copyWithin/);
});

test("runs are repeatable", () => {
  const code = "console.log(Math.random(), Math.random());";
  assert.equal(run(code).rec.output[0].text, run(code).rec.output[0].text);
  const [a, b] = run(code).rec.output[0].text.split(" ").map(Number);
  assert.ok(a >= 0 && a < 1 && b >= 0 && b < 1 && a !== b);
});

test("uninitialised variables are distinguishable", () => {
  const t = run("1;\nlet a = 2;");
  t.rec.seek(0);
  assert.equal(t.rec.stack[0].env.vars.get("a"), UNSET);
});
