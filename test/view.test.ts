import assert from "node:assert/strict";
import { test } from "node:test";
import { EXAMPLES } from "../src/examples.ts";
import { run } from "../src/lang/trace.ts";
import { buildView, describe } from "../src/view.ts";

/** The view just before the line containing `marker` runs for the nth time. */
function at(code: string, marker: string, nth = 1) {
  const t = run(code), pos = code.indexOf(marker);
  const around = t.steps.map((s, k) => [s, k] as const).filter(([s]) => s.node.start <= pos && pos < s.node.end);
  const smallest = Math.min(...around.map(([s]) => s.node.end - s.node.start));
  const i = around.filter(([s]) => s.node.end - s.node.start === smallest)[nth - 1][1];
  t.rec.seek(i);
  return { t, i, view: buildView(t, i) };
}
const show = (v: ReturnType<typeof buildView>) => v.frames.map((f) => `${f.name}: ${[...f.entries, ...f.captured].map((e) => `${e.name}=${e.cell.text || "@"}${e.changed ? "*" : ""}`).join(" ")}`);

test("frames show visible variables, innermost first to win, and mark changes", () => {
  const { view } = at("function f(a) {\n  let x = 1;\n  { let x = 2; a = 5;\n    HERE: a++; }\n}\nlet g = 1;\nf(3);", "a++");
  assert.deepEqual(show(view), ["Global: g=1", "f: a=5* x=2"]);
});

test("closures show what they captured", () => {
  const { view } = at(EXAMPLES.find((e) => e.id === "closures")!.code, "return name +", 3); // each return is two steps: before and after
  assert.deepEqual(show(view)[1], "(anonymous): name='apples' count=2*");
  assert.deepEqual([...view.boxes.values()].map((b) => [b.kind, b.entries.map((e) => e.name + "=" + e.cell.text)]), [
    ["function", ["name='apples'", "count=2"]], ["function", ["name='pears'", "count=0"]]]);
});

test("index variables point into the arrays they index", () => {
  const { view } = at("const a = [4, 5, 6], g = [[1, 2], [3, 4]];\nfor (let i = 1, r = 1, c = 0; i < 2; i++) { console.log(a[i], g[r][c]); }", "console.log");
  const [a, g] = view.order.map((id) => view.boxes.get(id)!);
  assert.deepEqual(a.pointers, [{ name: "i", index: 1 }]);
  assert.equal(g.kind, "grid");
  assert.deepEqual(g.pointers, [{ name: "r", index: 1 }]);
  assert.deepEqual(g.rows![1].pointers, [{ name: "c", index: 0 }]);
  assert.equal(a.max, 6);
});

test("shared and circular data is drawn once", () => {
  const { view } = at("const a = { n: 1 }; a.self = a; const row = [1, 2]; const g = [row, [3, 4]]; const l = [a, a];\n0;", "0;");
  assert.equal(view.boxes.size, 3);
  assert.equal(view.order.length, 3);
});

test("large values are cut short", () => {
  const { view } = at("const a = Array(500).fill(0); const o = []; for (let i = 0; i < 200; i++) o.push({ i });\n'HERE';", "'HERE'");
  assert.equal(view.boxes.get(view.order[0])!.hidden, 440);
  assert.ok(view.boxes.size <= 120);
});

test("followed values get readable names", () => {
  const { t } = at("const list = [1], o = { k: 2 }; const m = new Map([['x', 1]]);\n0;", "0;");
  const v = (n: string) => t.rec.stack[0].env.vars.get(n) as object;
  assert.deepEqual([describe(t.rec.stack, { owner: v("list"), key: 0 }), describe(t.rec.stack, { owner: v("o"), key: "k" }), describe(t.rec.stack, { owner: v("m"), key: "x" })],
    ["list[0]", "o.k", "m['x']"]);
});

for (const e of EXAMPLES) test(`every step of "${e.name}" can be drawn`, () => {
  const t = run(e.code);
  assert.equal(t.notice, null);
  assert.equal(t.steps.at(-1)!.kind, "end");
  assert.ok(t.steps.length < 4000, String(t.steps.length));
  for (let i = 0; i < t.steps.length; i += Math.ceil(t.steps.length / 300)) {
    t.rec.seek(i);
    const v = buildView(t, i);
    for (const b of v.boxes.values()) for (const c of b.children) assert.ok(v.boxes.has(c) || [...v.boxes.values()].some((x) => x.rows?.some((r) => r.id === c)) || v.hiddenBoxes);
  }
});
