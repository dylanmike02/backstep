/** Every program here must print the same thing in Backstep and in Node. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { native, ours } from "./helpers.ts";

const PROGRAMS: Record<string, string> = {
  formatting: `console.log(1, -0, "a", [1, "b'", null, undefined], { a: 1, "b-c": [ { d: { e: { f: 1 } } } ] }, [], {});
    console.log(new Map([["a", { x: 1 }], [2, "b"]]), new Set([1, "z"]), [[1, [2, [3, [4]]]]]); console.log();
    class P { constructor() { this.x = 1; } } console.log(new P(), P, class {}, function f() {}, () => 1, [function g() {}]);
    const o = { self: null }; console.log(["\\n\\t", 'q"', "it's"], true); console.log({ 2: "b", 1: "a", c: 0 });
    console.log(class B extends P {}); console.log(["new\\nline", "\\\\"], { get x() { return 1; } }.x)`,
  scopes: `let x = 1; { let x = 2; console.log(x); } console.log(x);
    var v = 1; { var v = 2; } console.log(v); console.log(typeof later); var later = 1;
    console.log(hoisted()); function hoisted() { return "h"; }
    const fns = []; for (let i = 0; i < 3; i++) fns.push(() => i++); console.log(fns.map((f) => f() + f()));
    var gs = []; for (var j = 0; j < 3; j++) gs.push(() => j); console.log(gs.map((f) => f()));
    const hs = []; for (const q of [1, 2]) hs.push(() => q); console.log(hs[0](), hs[1]());
    try { early; let early = 1; } catch (e) { console.log(e.name, e.message); }
    try { const k = 1; k = 2; } catch (e) { console.log(e.name, e.message); }
    try { nope; } catch (e) { console.log(e.message); } try { nope = 1; } catch (e) { console.log(e.message); }
    console.log(typeof nope); const fact = function f(n) { return n < 2 ? 1 : n * f(n - 1); }; console.log(fact(5));
    function p(a, b = a + 1, ...rest) { return [a, b, rest]; } console.log(p(1), p(1, undefined, 3, 4), p.length, p.name);`,
  control: `outer: for (let i = 0; i < 4; i++) { for (let j = 0; ; j++) { if (j === i) continue outer; if (i === 3) break outer; console.log(i, j); } }
    let n = 0; do { n++; if (n === 2) continue; } while (n < 4); console.log(n);
    for (const k in { b: 1, a: 2, 1: 3 }) console.log(k); for (const k in [7, 8]) console.log(k); for (const c of "h\\u{1F600}") console.log(c);
    function s(x) { switch (x) { case 1: return "one"; case 2: case 3: console.log("fall"); default: return "d"; case 4: break; } return "end"; }
    console.log([1, 2, 3, 4, 5].map((x) => s(x))); blk: { console.log("in"); break blk; }
    for (let i = 0, j = 5; i < j; i++, j--) console.log(i, j); let w = 3; while (w --> 0) if (w === 1) break; console.log(w);
    for (const [k, v] of new Map([["a", 1]])) console.log(k, v); for (const x of [1, 2, 3]) { switch (x) { case 2: continue; } console.log(x); }`,
  errors: `function f() { try { return "try"; } finally { console.log("fin"); } } console.log(f());
    function g() { try { throw new TypeError("t"); } catch ({ name, message }) { return name + message; } finally { console.log("fin2"); } } console.log(g());
    function h() { for (const x of [1, 2]) { try { continue; } finally { console.log("f", x); } } try { throw 1; } catch { return "c"; } } console.log(h());
    class My extends Error { constructor(m) { super(m); this.name = "My"; this.code = 7; } } 
    try { throw new My("boom"); } catch (e) { console.log(e.name, e.message, e.code, e instanceof My, e instanceof Error, e instanceof TypeError, String(e)); }
    try { try { throw 1; } finally { console.log("inner"); } } catch (e) { console.log(e); }
    function deep(n) { if (!n) throw new Error("deep"); { let q = n; deep(n - 1); } } let z = "kept"; try { deep(3); } catch (e) { console.log(e.message, z); }
    function o() { try { throw 1; } finally { return 2; } } console.log(o()); console.log(new RangeError("r") instanceof Error);`,
  messages: `const t = (f) => { try { f(); } catch (e) { console.log(e.name + ": " + e.message); } }; const u = undefined, nul = null, o = { a: 1 };
    t(() => u.x); t(() => nul.y.z); t(() => o.b.c); t(() => u[0]); t(() => o.nope()); t(() => o.a()); t(() => { u.x = 1; }); t(() => u());
    t(() => new o.a()); t(() => { for (const x of 5) ; }); t(() => [].reduce((a, b) => a)); t(() => new Array(-1)); t(() => "x".repeat(-1));
    t(() => { class A {} A(); }); t(() => 1 in "s"); t(() => ({}) instanceof 3); t(() => [1].map(3)); t(() => (1).toFixed(200)); t(() => Map());
    t(() => { class A { constructor() {} } class B extends A { constructor() { this.x = 1; } } new B(); }); t(() => JSON.parse("{"));
    t(() => { const { a } = null; }); t(() => { class G { get x() { return 1; } } new G().q.r; });`,
  classes: `class A { static n = 1; #secret = 42; y = this.base() + 1; constructor(x) { this.x = x; } base() { return 10; } get double() { return this.x * 2; }
      reveal() { return this.#secret; } static make(x) { return new this(x); } has(o) { return #secret in o; } toString() { return "A" + this.x; } }
    class B extends A { z = 3; constructor(x) { super(x + 1); this.w = this.z; } base() { return super.base() * 2; } show() { const f = () => super.base() + this.x; return f(); } }
    const b = new B(1); console.log(b, b.double, b.reveal(), b.show(), B.n, A.make(5), B.make(1).x, b.has(b), b.has({}), \`\${b}\`, b + "!", "x" in b, "base" in b);
    class C extends B {} console.log(new C(4).x, new C(1) instanceof A, new C(1).constructor === C, C.name, Object.keys(b));
    function Node(v) { this.v = v; } Node.prototype.get = function () { return this.v; }; console.log(new Node(3), new Node(4).get(), new Node(1) instanceof Node);
    const o = { v: 1, m() { return this.v; }, get g() { return this.v + 1; }, a: () => typeof this, ["c" + 1]: 2 }; console.log(o.m(), o.g, o.c1); const m = o.m; try { m(); } catch (e) { console.log(e.message); }
    console.log(o.m.call({ v: 9 }), o.m.bind({ v: 8 })(), Math.max.apply(null, [1, 5, 2]), typeof A, typeof b);`,
  destructuring: `let a = [3, 1, 2]; [a[0], a[2]] = [a[2], a[0]]; console.log(a); let [x, , y = 9, ...r] = [1, 2, undefined, 4, 5]; console.log(x, y, r);
    const { p, q: { s = 5 } = {}, ...others } = { p: 1, t: 2, u: 3 }; console.log(p, s, others); let i, j; ({ i, j = i } = { i: 4 }); console.log(i, j);
    const f = ({ a, b = 2 }, [c]) => a + b + c; console.log(f({ a: 1 }, [3])); let k = 1, l = 2; [k, l] = [l, k]; console.log(k, l); const [h] = "hey"; console.log(h);
    console.log([...a, ..."ab", ...new Set([1, 1])], { ...{ a: 1 }, b: 2, ...null }, Math.max(...a)); const o = {}; [o.x, o["y"]] = [1, 2]; console.log(o);`,
  operators: `let a = 5; a += 2; a **= 2; a %= 10; a <<= 2; console.log(a, a++, ++a, a--, -a, +"3", ~a, !a); let n = null; n ??= 4; n ||= 5; n &&= 6; console.log(n);
    const o = { a: { b: null } }; console.log(o?.a?.b?.c.d, o.x?.y(), o.x?.[1], o.a.b ?? "d", delete o.a, o, (1, 2)); let s = "5"; console.log(s * 2, s + 2, s - 2, s++, s);
    const c = { n: 0, get() { this.n++; return this; } }; c.get().n += 5; console.log(c.n); console.log([1, 2] + [3], [] + {}, [2] * [3], "b" + -0, null + 1, undefined + 1, true + true);
    console.log(typeof null, typeof [], typeof "", void_()); function void_() {} const arr = [1, 2, 3]; delete arr[5]; arr.length = 1; console.log(arr, arr.length); arr[2] = 9; console.log(arr.length, arr[2]);`,
  arrays: `const a = [5, 3, 10, 1]; console.log(a.sort(), a.sort((x, y) => x - y), a.reverse(), a.indexOf(10), a.includes(NaN), [NaN].includes(NaN), a.slice(-2), a.slice(1, -1));
    console.log(a.splice(1, 2, "x", "y", "z"), a, a.splice(-1), a.splice(0, 0), a, a.splice(), a); console.log(a.push(1, 2), a.pop(), a.shift(), a.unshift(0, 7), a, [].pop());
    console.log([1, [2, [3, [4]]]].flat(), [1, [2, [3]]].flat(Infinity), [1, 2].flatMap((x) => [x, [x]]), [3, 4].entries().next(), [...[7, 8].keys()], [1, 2, 3].at(-1));
    console.log([1, 2, 3, 4].filter((x) => x % 2), [1, 2, 3].reduce((s, x) => s + x), [1, 2, 3].reduceRight((s, x) => s + x, ""), [1, 2].some((x) => x > 1), [].every(() => false), [1, 2, 3].find((x) => x > 1), [1, 2].findIndex((x) => x > 5), [1, 2, 3].findLast((x) => x < 3));
    console.log(Array(3).fill(0), new Array(2, 3), Array.from({ length: 3 }, (_, i) => i * i), Array.from("ab"), Array.from(new Map([[1, 2]])), Array.of(7), [1, 2, 3].fill(9, 1, 2), [1, 2].concat(3, [4, [5]]), [1, null, [2, undefined]].join("-"));
    const grid = Array.from({ length: 2 }, () => Array(2).fill(0)); grid[1][0] = 5; console.log(grid, [3, 1, 2].toSorted(), [1, 2].toReversed(), ["b", undefined, "a"].sort(), Array.isArray(a), [1, 2, 3].lastIndexOf(3));
    const live = [1, 2, 3]; for (const x of live) { if (x === 1) live.push(4); console.log(x); } [1, 2].forEach((x, i, all) => console.log(x, i, all.length));`,
  collections: `const m = new Map(); m.set("a", 1).set("b", 2).set("a", 3); console.log(m.size, m.get("a"), m.has("z"), m.delete("a"), m.delete("a"), [...m], [...m.keys()], [...m.values()], m.keys().next().value);
    m.set("a", 9); console.log(m); m.forEach((v, k) => console.log(k, v)); m.clear(); console.log(m); const s = new Set("hello"); s.add("z").delete("h"); console.log(s, s.size, s.has("l"));
    const q = new Set([1]); for (const x of q) if (x < 4) q.add(x + 1); console.log(q); const k = {}; const w = new Map([[k, 1], [NaN, 2], [0, 3]]); console.log(w.get(k), w.get(NaN), w.get(-0), w.get({}));
    console.log(Object.entries({ a: 1, b: 2 }), Object.values("ab"), Object.assign({ a: 1 }, { b: 2 }, null), Object.fromEntries([["x", 1]]), Object.fromEntries(new Map([["y", 2]])));
    const count = {}; for (const c of "abca") count[c] = (count[c] || 0) + 1; console.log(count, "a" in count, count.hasOwnProperty("z"), Object.is(-0, 0), { "#": 1 });`,
  strings: `const s = " Hello, World "; console.log(s.trim(), s.length, s[1], s.at(-2), s.toUpperCase(), s.split(","), "abc".split(""), "a-b-c".replace("-", "+"), "a-b-c".replaceAll("-", "+"), s.indexOf("o"), s.includes("World"));
    console.log("5".padStart(3, "0"), "ab".repeat(3), "abc".slice(-2), "abc".substring(2, 0), "abc".charCodeAt(1), String.fromCharCode(97, 98), "b".localeCompare("a"), \`\${[1, 2]} \${{}} \${null}\`, "a" < "b", "10" < "9", 10 < "9");
    console.log((3.14159).toFixed(2), (255).toString(16), (255).toString(2), Number("12px"), parseInt("12px"), parseFloat("1.5e3x"), Number(""), Number([5]), Number("0x1f"), String([1, [2]]), Boolean(""), 0.1 + 0.2, 1e21, 1 / 3, (1234567.891).toLocaleString());
    console.log(JSON.stringify({ a: [1, "x", null, undefined, () => 1], b: undefined, c: { d: NaN } }), JSON.stringify([1, { a: 2 }], null, 2), JSON.parse('{"a":[1,{"b":null}]}'), Math.floor(-1.5), Math.trunc(-1.5), Math.hypot(3, 4), Math.sign(-3), isNaN("x"), Number.isInteger(5));`,
  algorithms: `function qs(a, lo = 0, hi = a.length - 1) { if (lo >= hi) return a; const p = a[hi]; let i = lo; for (let j = lo; j < hi; j++) if (a[j] < p) { [a[i], a[j]] = [a[j], a[i]]; i++; } [a[i], a[hi]] = [a[hi], a[i]]; qs(a, lo, i - 1); qs(a, i + 1, hi); return a; }
    console.log(qs([5, 2, 9, 1, 5, 6])); class LRU { constructor(n) { this.n = n; this.m = new Map(); } get(k) { if (!this.m.has(k)) return -1; const v = this.m.get(k); this.m.delete(k); this.m.set(k, v); return v; }
      put(k, v) { this.m.delete(k); this.m.set(k, v); if (this.m.size > this.n) this.m.delete(this.m.keys().next().value); } }
    const l = new LRU(2); l.put(1, 1); l.put(2, 2); l.get(1); l.put(3, 3); console.log(l.get(2), l.get(1), l); const perms = (a) => a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])); console.log(perms([1, 2, 3]));
    const memo = {}; const fib = (n) => memo[n] ??= n < 2 ? n : fib(n - 1) + fib(n - 2); console.log(fib(40)); const g = { a: ["b", "c"], b: ["d"], c: ["d"], d: [] }; const seen = new Set(["a"]), q = ["a"]; while (q.length) for (const x of g[q.shift()]) if (!seen.has(x)) { seen.add(x); q.push(x); } console.log([...seen].join(""));`,
  "more algorithms": `class Heap { #a = []; get size() { return this.#a.length; } push(x) { const a = this.#a; a.push(x); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
      pop() { const a = this.#a, top = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < a.length && a[c][0] < a[m][0]) m = c; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; } }
    const edges = { a: { b: 7, c: 3 }, b: { d: 2 }, c: { b: 1, d: 8 }, d: {} }, dist = Object.fromEntries(Object.keys(edges).map((k) => [k, Infinity])); dist.a = 0; const h = new Heap(); h.push([0, "a"]);
    while (h.size) { const [d, u] = h.pop(); if (d > dist[u]) continue; for (const [v, w] of Object.entries(edges[u])) if (d + w < dist[v]) { dist[v] = d + w; h.push([dist[v], v]); } } console.log(dist);
    const trie = {}; for (const w of ["car", "cat", "dog"]) { let n = trie; for (const c of w) n = n[c] ??= {}; n.end = true; } console.log(JSON.stringify(trie));
    const parent = [0, 1, 2, 3, 4]; const find = (x) => parent[x] === x ? x : (parent[x] = find(parent[x])); for (const [a, b] of [[0, 1], [3, 4], [1, 4]]) parent[find(a)] = find(b); console.log(parent.map(find), new Set(parent.map(find)).size);
    const dp = Array.from({ length: 4 }, () => new Array(8).fill(0)), wt = [1, 3, 4], val = [15, 20, 30]; for (let i = 1; i < 4; i++) for (let w = 0; w < 8; w++) { dp[i][w] = dp[i - 1][w]; if (wt[i - 1] <= w) dp[i][w] = Math.max(dp[i][w], dp[i - 1][w - wt[i - 1]] + val[i - 1]); } console.log(dp);
    const seq = (s) => { let best = "", l = 0; const seen = new Map(); for (let r = 0; r < s.length; r++) { if (seen.get(s[r]) >= l) l = seen.get(s[r]) + 1; seen.set(s[r], r); if (r - l + 1 > best.length) best = s.slice(l, r + 1); } return best; }; console.log(seq("abcabcbb"), seq("pwwkew"));
    const compose = (...fs) => (x) => fs.reduceRight((v, f) => f(v), x), curry = (f) => function g(...a) { return a.length >= f.length ? f(...a) : (...b) => g(...a, ...b); }; console.log(compose((x) => x + 1, (x) => x * 2)(5), curry((a, b, c) => a + b + c)(1)(2, 3));
    const groups = ["eat", "tea", "tan", "ate"].reduce((m, w) => { const k = [...w].sort().join(""); (m[k] ||= []).push(w); return m; }, {}); console.log(groups); const hanoi = (n, a, b, c) => n ? hanoi(n - 1, a, c, b) + 1 + hanoi(n - 1, c, b, a) : 0; console.log(hanoi(6, "a", "b", "c"));`,
};
for (const [name, code] of Object.entries(PROGRAMS)) test(name, () => assert.deepEqual(ours(code), native(code)));

const UNCAUGHT = ["throw new Error('x')", "throw 5", "throw { a: 1 }", "null.x", "let a = 1; { a.b.c }", "console.log(1); undefinedThing()", "class E2 extends Error {} throw new E2('m')"];
for (const code of UNCAUGHT) test(`uncaught: ${code}`, () => assert.deepEqual(ours(code), native(code)));

test("every operator on every kind of value", () => {
  const values = ["0", "-0", "1", "-1.5", "NaN", "Infinity", "''", "'5'", "'a'", "true", "false", "null", "undefined", "[]", "[5]", "[1, 2]", "({})",
    "({ valueOf() { return 7; } })", "({ toString() { return '8'; } })"];
  const ops = ["+", "-", "*", "/", "%", "**", "<", "<=", ">", ">=", "==", "!=", "===", "!==", "&", "|", "^", "<<", ">>", ">>>", "&&", "||"];
  for (const op of ops) {
    // One program per operator keeps failures readable.
    const code = `const v = () => [${values}]; for (let i = 0; i < ${values.length}; i++) { const row = []; for (let j = 0; j < ${values.length}; j++) row.push(typeof (v()[i] ${op} v()[j]), v()[i] ${op} v()[j]); console.log(...row); }`;
    const strip = (lines: string[]) => lines.map((l) => l.replace(/\[Function: \w+\]/g, "fn"));
    assert.deepEqual(strip(ours(code)), strip(native(code)), op);
  }
});
