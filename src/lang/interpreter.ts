/** Evaluates the syntax tree directly, reporting each statement and each change to a Recorder. */
import type { Node, Program } from "acorn";
import { children } from "./check.ts";
import { globals, methodsOf, unsupportedGlobal, unsupportedMethod } from "./builtins.ts";
import { errorText, inspect, ownKeys } from "./format.ts";
import { LimitReached, type Recorder } from "./recorder.ts";
import {
  Arr, Env, Fn, type Frame, Getter, Iter, MapVal, Obj, type Primitive, SetVal, UNSET, type Value, isObject,
} from "./values.ts";

/** A JavaScript exception thrown by the program being run. */
export class Thrown {
  readonly value: Value;
  constructor(value: Value) { this.value = value; }
}

type Completion = null | { type: "break" | "continue"; label: string | null } | { type: "return"; value: Value };

/**
 * Recursion limit, counted in levels of nested syntax across all active calls, because that is what
 * uses up the host's stack. It has to trip well before the host's does (see the recursion tests).
 */
const MAX_NESTING = 4000;
const MAX_STRING = 1_000_000;
const MAX_ARRAY = 100_000;

export class Interpreter {
  readonly rec: Recorder;
  readonly source: string;
  readonly globalEnv: Env;
  private readonly builtins: Map<string, Value>;
  private readonly errors: Map<string, Fn>;
  /** The innermost expression that failed, for pointing at runtime errors. */
  failedAt: Node | null = null;
  /** Set when the recursion limit was reached, which a real browser might not have done yet. */
  tooDeep: Thrown | null = null;
  private nesting = 0;
  private seed = 0x2f6e2b1;

  constructor(source: string, rec: Recorder) {
    this.source = source;
    this.rec = rec;
    const g = globals();
    this.builtins = g.values;
    this.errors = g.errors;
    this.globalEnv = new Env(null);
  }

  run(program: Program): void {
    const frame: Frame = { name: "", env: this.globalEnv, base: this.globalEnv, fn: null, site: null };
    this.rec.push(frame);
    try {
      this.hoistVars(program.body, this.globalEnv);
      this.block(program.body, this.globalEnv);
      this.rec.step({ type: "End", start: program.end, end: program.end } as Node, "end");
    } catch (e) {
      const at = this.failedAt ?? this.rec.steps.at(-1)?.node ?? program;
      if (e instanceof RangeError && /call stack|recursion/i.test(e.message)) {
        // The host's own stack ran out, e.g. in JSON.stringify of a very long linked list.
        this.rec.discardPartial();
        e = new LimitReached("Stopped: this is nested too deeply to follow");
      }
      if (e instanceof LimitReached) {
        this.rec.step(at, "end");
        throw e;
      }
      if (!(e instanceof Thrown)) throw e;
      const text = e.value instanceof Obj && e.value.isError ? errorText(e.value) : `Uncaught ${inspect(e.value)}`;
      this.rec.step(at, "error", text);
      if (e === this.tooDeep) throw new LimitReached("Backstep stops at about 400 nested calls. A browser allows more.");
    }
  }

  /** Deterministic Math.random, so a run can be repeated and shared. */
  random(): number {
    this.seed = (this.seed + 0x6d2b79f5) | 0;
    let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /* ---------- errors and limits ---------- */

  error(type: string, message: string): Thrown {
    const e = new Obj(this.errors.get(type)!.proto);
    e.isError = true;
    e.props.set("message", message);
    return new Thrown(e);
  }
  text(node: Node): string {
    const s = this.source.slice(node.start, node.end).replace(/\s+/g, " ");
    return s.length > 60 ? s.slice(0, 57) + "..." : s;
  }
  checkSize(n: number, what: "string" | "array" = "array"): void {
    if (n > (what === "string" ? MAX_STRING : MAX_ARRAY)) {
      throw new LimitReached(`Stopped: this would create ${what === "string" ? "a string" : "an array"} too large to show`);
    }
  }

  /* ---------- scopes ---------- */

  private lookup(name: string, env: Env): Env | null {
    for (let e: Env | null = env; e; e = e.parent) if (e.vars.has(name)) return e;
    return null;
  }
  private read(name: string, env: Env): Value {
    const e = this.lookup(name, env);
    if (e) {
      const v = e.vars.get(name);
      if (v === UNSET) throw this.error("ReferenceError", `Cannot access '${name}' before initialization`);
      return v as Value;
    }
    if (this.builtins.has(name)) return this.builtins.get(name)!;
    const missing = unsupportedGlobal(name);
    if (missing) throw new LimitReached(missing);
    throw this.error("ReferenceError", `${name} is not defined`);
  }
  private write(name: string, value: Value, env: Env): void {
    const e = this.lookup(name, env);
    if (!e) throw this.error("ReferenceError", `${name} is not defined`);
    if (e.vars.get(name) === UNSET) throw this.error("ReferenceError", `Cannot access '${name}' before initialization`);
    if (e.consts.has(name)) throw this.error("TypeError", "Assignment to constant variable.");
    this.rec.set(e.lineage, e.vars, name, value);
  }
  private init(name: string, value: Value, env: Env): void {
    this.rec.set(env.lineage, env.vars, name, value);
  }

  /** `var` belongs to the whole function. */
  private hoistVars(node: any, env: Env): void {
    if (Array.isArray(node)) { for (const n of node) this.hoistVars(n, env); return; }
    if (!node || typeof node.type !== "string" || /Function|Class|Expression/.test(node.type)) return;
    if (node.type === "VariableDeclaration" && node.kind === "var") {
      for (const d of node.declarations) for (const n of names(d.id)) if (!env.vars.has(n)) env.vars.set(n, undefined);
    }
    for (const key of ["body", "consequent", "alternate", "init", "left", "cases", "block", "handler", "finalizer"]) {
      if (node[key]) this.hoistVars(node[key], env);
    }
  }
  /** Declare what a block contains before running it. */
  private hoist(body: any[], env: Env): void {
    for (const s of body) {
      if (s.type === "VariableDeclaration" && s.kind !== "var") {
        for (const d of s.declarations) for (const n of names(d.id)) {
          env.vars.set(n, UNSET);
          if (s.kind === "const") env.consts.add(n);
        }
      } else if (s.type === "ClassDeclaration") env.vars.set(s.id.name, UNSET);
    }
    for (const s of body) if (s.type === "FunctionDeclaration") env.vars.set(s.id.name, this.makeFn(s, env, s.id.name));
  }

  /**
   * Run `f` in a nested scope. When `f` throws, the scope and call stack stay as they are, so an
   * uncaught error can be inspected where it happened; `try` puts them back with recover().
   */
  private within<T>(env: Env, f: () => T): T {
    const outer = this.rec.stack.at(-1)!.env;
    this.rec.scope(env);
    const result = f();
    this.rec.scope(outer);
    return result;
  }
  private recover(depth: number, env: Env, nesting: number): void {
    this.nesting = nesting;
    while (this.rec.stack.length > depth) this.rec.pop();
    if (this.rec.stack.at(-1)!.env !== env) this.rec.scope(env);
    this.failedAt = null;
  }

  /* ---------- statements ---------- */

  private block(body: any[], env: Env): Completion {
    this.hoist(body, env);
    for (const s of body) {
      const c = this.exec(s, env);
      if (c) return c;
    }
    return null;
  }

  private exec(n: any, env: Env, label: string | null = null): Completion {
    const rec = this.rec;
    switch (n.type) {
      case "ExpressionStatement": rec.step(n); this.eval(n.expression, env); return null;
      case "VariableDeclaration": rec.step(n); this.declareAll(n, env); return null;
      case "FunctionDeclaration": case "EmptyStatement": return null;
      case "ClassDeclaration": rec.step(header(n)); this.init(n.id.name, this.makeClass(n, env, n.id.name), env); return null;
      case "ReturnStatement": return this.returnFrom(n, env);
      case "BlockStatement": {
        if (!n.body.some(scoped)) return this.block(n.body, env);
        const inner = new Env(env);
        return this.within(inner, () => this.block(n.body, inner));
      }
      case "IfStatement":
        rec.step(n.test);
        if (truthy(this.eval(n.test, env))) return this.exec(n.consequent, env);
        return n.alternate ? this.exec(n.alternate, env) : null;
      case "LabeledStatement": {
        const c = this.exec(n.body, env, n.label.name);
        return c?.type === "break" && c.label === n.label.name ? null : c;
      }
      case "BreakStatement": rec.step(n); return { type: "break", label: n.label?.name ?? null };
      case "ContinueStatement": rec.step(n); return { type: "continue", label: n.label?.name ?? null };
      case "WhileStatement": return this.whileLoop(n, env, label);
      case "DoWhileStatement": return this.doWhileLoop(n, env, label);
      case "ForStatement": return this.forLoop(n, env, label);
      case "ForOfStatement": return this.forEach(n, env, label);
      case "ForInStatement": return this.forEach(n, env, label);
      case "SwitchStatement": return this.switch(n, env);
      case "ThrowStatement": {
        rec.step(n);
        const value = this.eval(n.argument, env);
        this.failedAt = n;
        throw new Thrown(value);
      }
      case "TryStatement": return this.try(n, env);
    }
    throw new Error(`unhandled statement ${n.type}`);
  }

  private returnFrom(n: any, env: Env): Completion {
    const rec = this.rec;
    rec.step(n);
    const value = n.argument ? this.eval(n.argument, env) : undefined;
    rec.step(n, "return", value);
    return { type: "return", value };
  }
  private whileLoop(n: any, env: Env, label: string | null): Completion {
    const rec = this.rec;
    for (;;) {
      rec.step(n.test);
      if (!truthy(this.eval(n.test, env))) return null;
      const c = this.exec(n.body, env);
      if (c && !continues(c, label)) return leave(c);
    }
  }
  private doWhileLoop(n: any, env: Env, label: string | null): Completion {
    const rec = this.rec;
    for (;;) {
      const c = this.exec(n.body, env);
      if (c && !continues(c, label)) return leave(c);
      rec.step(n.test);
      if (!truthy(this.eval(n.test, env))) return null;
    }
  }

  private declareAll(n: any, env: Env): void {
    for (const d of n.declarations) {
      if (n.kind === "var") {
        if (d.init) this.bind(d.id, this.named(d.init, env, d.id), env, "assign");
      } else this.bind(d.id, d.init ? this.named(d.init, env, d.id) : undefined, env, "init");
    }
  }

  private forLoop(n: any, env: Env, label: string | null): Completion {
    const rec = this.rec;
    const own = n.init?.type === "VariableDeclaration" && n.init.kind !== "var";
    let scope = own ? new Env(env) : env;
    const loop = (): Completion => {
      if (own) this.hoist([n.init], scope);
      if (n.init) {
        rec.step(n.init);
        if (n.init.type === "VariableDeclaration") this.declareAll(n.init, scope); else this.eval(n.init, scope);
      }
      for (;;) {
        if (n.test) {
          rec.step(n.test);
          if (!truthy(this.eval(n.test, scope))) return null;
        } else rec.step(header(n)); // so that even an empty endless loop counts steps
        const c = this.exec(n.body, scope);
        if (c && !continues(c, label)) return leave(c);
        if (own) { // closures made in this iteration keep this iteration's variables
          scope = new Env(env, scope);
          rec.scope(scope);
        }
        if (n.update) { rec.step(n.update); this.eval(n.update, scope); }
      }
    };
    return own ? this.within(scope, loop) : loop();
  }

  private forEach(n: any, env: Env, label: string | null): Completion {
    this.rec.step(n.right);
    const over = this.eval(n.right, env);
    const declares = n.left.type === "VariableDeclaration";
    const own = declares && n.left.kind !== "var";
    const target = declares ? n.left.declarations[0].id : n.left;
    const values = n.type === "ForOfStatement" ? this.iterate(over, n.right) : this.keysOf(over)[Symbol.iterator]();
    const lineage = new Env(env);
    const at = { type: "ForHeader", start: n.left.start, end: n.right.end, loc: n.loc } as Node;
    for (;;) {
      const next = values.next();
      if (next.done) return null;
      this.rec.step(at);
      const once = (scope: Env): Completion => {
        if (own) this.hoist([n.left], scope);
        this.bind(target, next.value, scope, own ? "init" : "assign");
        return this.exec(n.body, scope);
      };
      const inner = own ? new Env(env, lineage) : env;
      const c = own ? this.within(inner, () => once(inner)) : once(env);
      if (c && !continues(c, label)) return leave(c);
    }
  }

  private switch(n: any, env: Env): Completion {
    this.rec.step(n.discriminant);
    const value = this.eval(n.discriminant, env), inner = new Env(env);
    return this.within(inner, () => {
      this.hoist(n.cases.flatMap((c: any) => c.consequent), inner);
      let from = n.cases.findIndex((c: any) => c.test && this.eval(c.test, inner) === value);
      if (from < 0) from = n.cases.findIndex((c: any) => !c.test);
      if (from < 0) return null;
      for (const c of n.cases.slice(from)) for (const s of c.consequent) {
        const done = this.exec(s, inner);
        if (done) return done.type === "break" && !done.label ? null : done;
      }
      return null;
    });
  }

  private try(n: any, env: Env): Completion {
    const depth = this.rec.stack.length, scope = this.rec.stack.at(-1)!.env;
    const nesting = this.nesting;
    const guarded = (): Completion => {
      if (!n.handler) return this.exec(n.block, env);
      try {
        return this.exec(n.block, env);
      } catch (e) {
        if (!(e instanceof Thrown)) throw e;
        this.recover(depth, scope, nesting);
        const inner = new Env(env), thrown = e.value;
        return this.within(inner, () => {
          if (n.handler.param) {
            for (const name of names(n.handler.param)) inner.vars.set(name, UNSET);
            this.bind(n.handler.param, thrown, inner, "init");
          }
          return this.exec(n.handler.body, inner);
        });
      }
    };
    if (!n.finalizer) return guarded();
    let result: Completion = null, failure: unknown = null, at: Node | null = null;
    try {
      result = guarded();
    } catch (e) {
      if (!(e instanceof Thrown)) throw e;
      failure = e;
      at = this.failedAt;
      this.recover(depth, scope, nesting);
    }
    const last = this.exec(n.finalizer, env);
    if (last) return last;
    if (failure) { this.failedAt = at; throw failure; }
    return result;
  }

  /* ---------- binding and assignment ---------- */

  private bind(p: any, value: Value, env: Env, mode: "init" | "assign"): void {
    switch (p.type) {
      case "Identifier": mode === "init" ? this.init(p.name, value, env) : this.write(p.name, value, env); return;
      case "MemberExpression": this.setMember(this.eval(p.object, env), this.key(p, env), value, p); return;
      case "AssignmentPattern":
        this.bind(p.left, value === undefined ? this.named(p.right, env, p.left) : value, env, mode); return;
      case "ArrayPattern": {
        const it = this.iterate(value, p);
        for (const el of p.elements) {
          if (el?.type === "RestElement") { this.bind(el.argument, new Arr([...{ [Symbol.iterator]: () => it }]), env, mode); return; }
          const next = it.next();
          if (el) this.bind(el, next.done ? undefined : next.value, env, mode);
        }
        return;
      }
      case "ObjectPattern": {
        if (value === null || value === undefined) {
          this.failedAt = p;
          const first = p.properties[0], name = first?.key?.type === "Identifier" && !first.computed ? `property '${first.key.name}' of '${value}'` : `'${value}'`;
          throw this.error("TypeError", `Cannot destructure ${name} as it is ${value}.`);
        }
        const used = new Set<string>();
        for (const prop of p.properties) {
          if (prop.type === "RestElement") {
            const rest = new Obj(this.objectProto);
            for (const k of this.keysOf(value)) if (!used.has(k)) rest.props.set(k, this.get(value, k));
            this.bind(prop.argument, rest, env, mode);
          } else {
            const k = this.propertyKey(prop, env);
            used.add(String(k));
            this.bind(prop.value, this.get(value, k), env, mode);
          }
        }
        return;
      }
    }
    throw new Error(`unhandled pattern ${p.type}`);
  }

  /** Evaluate, giving anonymous functions and classes the name of what they are assigned to. */
  private named(n: any, env: Env, target: any): Value {
    if (target.type === "Identifier") return this.evalNamed(n, env, target.name);
    return this.eval(n, env);
  }
  private evalNamed(n: any, env: Env, name: string): Value {
    if (n.type === "ArrowFunctionExpression" || (n.type === "FunctionExpression" && !n.id)) return this.makeFn(n, env, name);
    if (n.type === "ClassExpression" && !n.id) return this.makeClass(n, env, name);
    return this.eval(n, env);
  }

  /* ---------- expressions ---------- */

  /** Only dispatches: this frame is repeated at every level of nesting, so it has to stay small. */
  eval(n: any, env: Env): Value {
    switch (n.type) {
      case "Literal": return n.value;
      case "Identifier": return this.identifier(n, env);
      case "MemberExpression": case "CallExpression": return plain(this.chain(n, env));
      case "ChainExpression": return plain(this.chain(n.expression, env));
      case "BinaryExpression": return this.operate(n, env);
      case "LogicalExpression": return this.logical(n, env);
      case "AssignmentExpression": return this.assign(n, env);
      case "UpdateExpression": return this.update(n, env);
      case "ConditionalExpression": return this.eval(truthy(this.eval(n.test, env)) ? n.consequent : n.alternate, env);
      case "UnaryExpression": return this.unary(n, env);
      case "ArrayExpression": return this.array(n, env);
      case "ObjectExpression": return this.object(n, env);
      case "ArrowFunctionExpression": return this.makeFn(n, env, "");
      case "FunctionExpression": return this.functionExpression(n, env);
      case "ClassExpression": return this.makeClass(n, env, n.id?.name ?? "");
      case "NewExpression": return this.create(n, env);
      case "ThisExpression": return this.readThis(env);
      case "TemplateLiteral": return this.template(n, env);
      case "SequenceExpression": return this.sequence(n, env);
    }
    throw new Error(`unhandled expression ${n.type}`);
  }

  private identifier(n: any, env: Env): Value {
    try { return this.read(n.name, env); } catch (e) { this.failedAt ??= n; throw e; }
  }
  private operate(n: any, env: Env): Value {
    if (n.left.type === "PrivateIdentifier") {
      const o = this.eval(n.right, env);
      return o instanceof Obj && o.props.has("\0#" + n.left.name);
    }
    return this.binary(n.operator, this.eval(n.left, env), this.eval(n.right, env), n);
  }
  private logical(n: any, env: Env): Value {
    const l = this.eval(n.left, env);
    return decides(n.operator, l) ? l : this.eval(n.right, env);
  }
  private update(n: any, env: Env): Value {
    const [get, set] = this.reference(n.argument, env);
    const old = this.toNumber(get());
    set(n.operator === "++" ? old + 1 : old - 1);
    return n.prefix ? (n.operator === "++" ? old + 1 : old - 1) : old;
  }
  private array(n: any, env: Env): Value {
    const items: Value[] = [];
    for (const el of n.elements) {
      if (!el) items.push(undefined);
      else if (el.type === "SpreadElement") for (const v of this.values(this.eval(el.argument, env), el.argument)) items.push(v);
      else items.push(this.eval(el, env));
      this.checkSize(items.length);
    }
    return new Arr(items);
  }
  private functionExpression(n: any, env: Env): Value {
    if (!n.id) return this.makeFn(n, env, "");
    const inner = new Env(env), fn = this.makeFn(n, inner, n.id.name);
    inner.vars.set(n.id.name, fn);
    return fn;
  }
  private create(n: any, env: Env): Value {
    const fn = this.eval(n.callee, env), args = this.args(n.arguments, env);
    if (!(fn instanceof Fn) || !(fn.construct || (fn.node && fn.node.type !== "ArrowFunctionExpression" && !fn.home) || fn.isClass)) {
      this.failedAt = n;
      throw this.error("TypeError", `${this.text(n.callee)} is not a constructor`);
    }
    return this.construct(fn, args, n);
  }
  private template(n: any, env: Env): Value {
    let s = "";
    n.quasis.forEach((q: any, i: number) => {
      s += q.value.cooked;
      if (i < n.expressions.length) s += this.toText(this.eval(n.expressions[i], env));
      this.checkSize(s.length, "string");
    });
    return s;
  }
  private sequence(n: any, env: Env): Value {
    let last: Value;
    for (const e of n.expressions) last = this.eval(e, env);
    return last;
  }

  private readThis(env: Env): Value {
    const e = this.lookup("this", env);
    if (!e) return undefined;
    const v = e.vars.get("this");
    if (v === UNSET) {
      throw this.error("ReferenceError", "Must call super constructor in derived class before accessing 'this' or returning from derived constructor");
    }
    return v as Value;
  }

  /** Member access and calls. SKIP travels outward when `?.` finds nothing. */
  private chain(n: any, env: Env): Value | typeof SKIP {
    if (n.type === "MemberExpression") return this.member(n, env)[1];
    return n.type === "CallExpression" ? this.callExpression(n, env) : this.eval(n, env);
  }
  private callExpression(n: any, env: Env): Value | typeof SKIP {
    if (n.callee.type === "Super") return this.callSuper(n, env);
    let self: Value, fn: Value | typeof SKIP;
    if (n.callee.type === "MemberExpression") [self, fn] = this.member(n.callee, env);
    else fn = this.chain(n.callee, env);
    if (fn === SKIP || (n.optional && (fn === null || fn === undefined))) return SKIP;
    const args = this.args(n.arguments, env);
    if (!(fn instanceof Fn)) {
      this.failedAt = n.callee;
      throw this.error("TypeError", `${this.text(n.callee)} is not a function`);
    }
    if (fn.isClass) {
      this.failedAt = n;
      throw this.error("TypeError", `Class constructor ${fn.name} cannot be invoked without 'new'`);
    }
    return this.call(fn, self, args, n);
  }

  private member(n: any, env: Env): [Value, Value | typeof SKIP] {
    if (n.object.type === "Super") {
      const self = this.readThis(env), fn = this.lookup("\0fn", env)!.vars.get("\0fn") as Fn;
      return [self, this.lookupProp(fn.home?.proto ?? null, this.key(n, env), self)];
    }
    const object = this.chain(n.object, env);
    if (object === SKIP || (n.optional && (object === null || object === undefined))) return [undefined, SKIP];
    const key = this.key(n, env);
    try {
      return [object as Value, this.get(object as Value, key)];
    } catch (e) {
      this.failedAt ??= n;
      throw e;
    }
  }

  private key(n: any, env: Env): Value {
    if (n.property.type === "PrivateIdentifier") return "\0#" + n.property.name;
    return n.computed ? this.eval(n.property, env) : n.property.name;
  }
  private propertyKey(p: any, env: Env): Value {
    if (p.key.type === "PrivateIdentifier") return "\0#" + p.key.name;
    if (p.computed) return this.toKey(this.eval(p.key, env));
    return p.key.type === "Identifier" ? p.key.name : String(p.key.value);
  }

  private args(list: any[], env: Env): Value[] {
    const out: Value[] = [];
    for (const a of list) {
      if (a.type === "SpreadElement") for (const v of this.values(this.eval(a.argument, env), a.argument)) out.push(v);
      else out.push(this.eval(a, env));
    }
    return out;
  }

  private reference(n: any, env: Env): [() => Value, (v: Value) => void] {
    if (n.type === "Identifier") return [() => this.eval(n, env), (v) => this.assignName(n, v, env)];
    const object = n.object.type === "Super" ? this.readThis(env) : this.eval(n.object, env);
    const key = this.key(n, env);
    return [() => { try { return this.get(object, key); } catch (e) { this.failedAt ??= n; throw e; } },
      (v) => this.setMember(object, key, v, n)];
  }
  private assignName(n: any, v: Value, env: Env): void {
    try { this.write(n.name, v, env); } catch (e) { this.failedAt ??= n; throw e; }
  }

  private assign(n: any, env: Env): Value {
    if (n.operator === "=") {
      if (n.left.type === "Identifier") {
        const v = this.evalNamed(n.right, env, n.left.name);
        this.assignName(n.left, v, env);
        return v;
      }
      if (n.left.type === "MemberExpression") {
        const [, set] = this.reference(n.left, env), v = this.eval(n.right, env);
        set(v);
        return v;
      }
      const v = this.eval(n.right, env);
      this.bind(n.left, v, env, "assign");
      return v;
    }
    const [get, set] = this.reference(n.left, env), old = get(), op = n.operator.slice(0, -1);
    if (op === "&&" || op === "||" || op === "??") {
      if (decides(op, old)) return old;
      const v = this.eval(n.right, env);
      set(v);
      return v;
    }
    const v = this.binary(op, old, this.eval(n.right, env), n);
    set(v);
    return v;
  }

  private unary(n: any, env: Env): Value {
    if (n.operator === "typeof") {
      if (n.argument.type === "Identifier" && !this.lookup(n.argument.name, env) && !this.builtins.has(n.argument.name)
        && !unsupportedGlobal(n.argument.name)) return "undefined";
      const v = this.eval(n.argument, env);
      return v instanceof Fn ? "function" : typeof v;
    }
    if (n.operator === "delete") {
      if (n.argument.type !== "MemberExpression") return true;
      const o = this.eval(n.argument.object, env), k = this.toKey(this.key(n.argument, env));
      if (o instanceof Obj || o instanceof Fn) this.rec.delete(o, o.props, k);
      else if (o instanceof Arr && isIndex(k) && +k < o.items.length) this.rec.splice(o, +k, 1, [undefined]);
      return true;
    }
    const v = this.eval(n.argument, env);
    switch (n.operator) {
      case "!": return !truthy(v);
      case "-": return -this.toNumber(v);
      case "+": return this.toNumber(v);
      case "~": return ~this.toNumber(v);
    }
    throw new Error(`unhandled operator ${n.operator}`);
  }

  binary(op: string, a: Value, b: Value, n?: Node): Value {
    switch (op) {
      case "===": return a === b;
      case "!==": return a !== b;
      case "instanceof": {
        if (!(b instanceof Fn)) {
          this.failedAt = n ?? null;
          throw this.error("TypeError", `Right-hand side of 'instanceof' is not ${isObject(b) ? "callable" : "an object"}`);
        }
        if (b.native || b.construct) {
          if (b.name === "Array") return a instanceof Arr;
          if (b.name === "Map") return a instanceof MapVal;
          if (b.name === "Set") return a instanceof SetVal;
          if (b.name === "Object") return isObject(a);
        }
        if (a instanceof Obj && b.proto) for (let p = a.proto; p; p = p.proto) if (p === b.proto) return true;
        return false;
      }
      case "in": {
        if (!isObject(b)) {
          this.failedAt = n ?? null;
          throw this.error("TypeError", `Cannot use 'in' operator to search for '${this.toText(a)}' in ${this.toText(b)}`);
        }
        const k = this.toKey(a);
        if (b instanceof Arr) return isIndex(k) ? +k < b.items.length : k === "length";
        for (let o: Obj | Fn | null = b as Obj; o; o = o.proto) {
          if (o.props?.has(k)) return true;
          if (o instanceof Fn) return false;
        }
        return false;
      }
      case "==": case "!=": {
        const eq = isObject(a) && isObject(b) ? a === b
          : a === null || a === undefined || b === null || b === undefined ? (a ?? null) === (b ?? null) && !isObject(a) && !isObject(b)
            // eslint-disable-next-line eqeqeq
            : this.toPrimitive(a) == this.toPrimitive(b);
        return op === "==" ? eq : !eq;
      }
    }
    const hint = op === "+" ? "default" : "number";
    const x = this.toPrimitive(a, hint) as any, y = this.toPrimitive(b, hint) as any;
    switch (op) {
      case "+": {
        const r = x + y;
        if (typeof r === "string") this.checkSize(r.length, "string");
        return r;
      }
      case "-": return x - y;
      case "*": return x * y;
      case "/": return x / y;
      case "%": return x % y;
      case "**": return x ** y;
      case "<": return x < y;
      case "<=": return x <= y;
      case ">": return x > y;
      case ">=": return x >= y;
      case "&": return x & y;
      case "|": return x | y;
      case "^": return x ^ y;
      case "<<": return x << y;
      case ">>": return x >> y;
      case ">>>": return x >>> y;
    }
    throw new Error(`unhandled operator ${op}`);
  }

  /* ---------- objects ---------- */

  get objectProto(): Obj { return (this.builtins.get("Object") as Fn).proto!; }

  private object(n: any, env: Env): Obj {
    const o = new Obj(this.objectProto);
    for (const p of n.properties) {
      if (p.type === "SpreadElement") {
        const from = this.eval(p.argument, env);
        for (const k of this.keysOf(from)) o.props.set(k, this.get(from, k));
        continue;
      }
      const key = String(this.propertyKey(p, env));
      if (p.kind === "get") o.props.set(key, new Getter(this.makeFn(p.value, env, key)));
      else {
        const v = this.evalNamed(p.value, env, key);
        if (p.method && v instanceof Fn) v.home = o;
        o.props.set(key, v);
      }
    }
    return o;
  }

  get(o: Value, key: Value): Value {
    if (o === null || o === undefined) {
      throw this.error("TypeError", `Cannot read properties of ${o} (reading '${isObject(key) ? this.toText(key) : String(key).replace("\0", "")}')`);
    }
    if (o instanceof Arr && typeof key === "number") return o.items[key];
    const k = this.toKey(key);
    if (o instanceof Arr) {
      if (k === "length") return o.items.length;
      if (isIndex(k)) return o.items[+k];
    } else if (typeof o === "string") {
      if (k === "length") return o.length;
      if (isIndex(k)) return o[+k];
    } else if (o instanceof MapVal || o instanceof SetVal) {
      if (k === "size") return o.entries.size;
    } else if (o instanceof Obj) {
      const v = this.lookupProp(o, k, o);
      if (v !== undefined || this.hasProp(o, k)) return v;
      if (k[0] === "\0") throw this.error("TypeError", `Cannot read private member ${k.slice(1)} from an object whose class did not declare it`);
    } else if (o instanceof Fn) {
      for (let f: Fn | null = o; f; f = f.superclass) {
        const v = f.props.get(k);
        if (v instanceof Getter) return this.call(v.fn, o, []);
        if (f.props.has(k)) return v as Value;
      }
      if (k === "prototype") return o.proto ?? undefined;
      if (k === "name") return o.name;
      if (k === "length") return o.node ? arity(o.node) : 0;
    }
    const method = methodsOf(o).get(k);
    if (method) return method;
    const missing = unsupportedMethod(o, k);
    if (missing) throw new LimitReached(missing);
    return undefined;
  }
  private hasProp(o: Obj, k: string): boolean {
    for (let p: Obj | null = o; p; p = p.proto) if (p.props.has(k)) return true;
    return false;
  }
  lookupProp(o: Obj | null, key: Value, self: Value): Value {
    const k = this.toKey(key);
    for (let p = o; p; p = p.proto) {
      if (p.props.has(k)) {
        const v = p.props.get(k);
        return v instanceof Getter ? this.call(v.fn, self, []) : v;
      }
      if (k === "constructor" && p.ctor) return p.ctor;
    }
    return undefined;
  }

  private setMember(o: Value, key: Value, value: Value, n: Node): void {
    if (!isObject(o)) {
      this.failedAt = n;
      if (o === null || o === undefined) throw this.error("TypeError", `Cannot set properties of ${o} (setting '${this.toText(key)}')`);
      throw this.error("TypeError", `Cannot create property '${this.toText(key)}' on ${typeof o} '${this.toText(o)}'`);
    }
    const k = this.toKey(key);
    if (o instanceof Arr) {
      const items = o.items;
      if (k === "length") {
        const len = this.toNumber(value);
        this.checkSize(len);
        if (len < items.length) this.rec.splice(o, len, items.length - len, []);
        else if (len > items.length) this.rec.splice(o, items.length, 0, Array(len - items.length).fill(undefined));
      } else if (isIndex(k)) {
        const i = +k;
        if (i < items.length) this.rec.splice(o, i, 1, [value]);
        else {
          this.checkSize(i + 1);
          this.rec.splice(o, items.length, 0, [...Array(i - items.length).fill(undefined), value]);
        }
      } else {
        this.failedAt = n;
        throw new LimitReached(`Setting '${k}' on an array isn't supported`);
      }
      return;
    }
    if (o instanceof Obj || o instanceof Fn) {
      if (o instanceof Obj) for (let p: Obj | null = o; p; p = p.proto) {
        if (p.props.get(k) instanceof Getter) {
          this.failedAt = n;
          throw this.error("TypeError", `Cannot set property ${k} of ${inspect(o)} which has only a getter`);
        }
      }
      if (o instanceof Fn && k === "prototype") throw new LimitReached("Replacing a function's prototype isn't supported");
      this.rec.set(o, o.props, k, value);
      return;
    }
    this.failedAt = n;
    throw new LimitReached(`Setting '${k}' on a ${o instanceof MapVal ? "Map" : "Set"} isn't supported; use its methods`);
  }

  keysOf(o: Value): string[] {
    if (typeof o === "string") return Array.from({ length: o.length }, (_, i) => String(i));
    if (o instanceof Arr) return o.items.map((_, i) => String(i));
    return o instanceof Obj || o instanceof Fn ? ownKeys(o.props) : [];
  }

  /* ---------- iteration ---------- */

  iterate(v: Value, n?: Node): Iterator<Value> {
    if (v instanceof Arr) return v.items[Symbol.iterator](); // live, like the real thing
    if (typeof v === "string") return v[Symbol.iterator]();
    if (v instanceof SetVal) return v.entries.keys();
    if (v instanceof MapVal) {
      const it = v.entries[Symbol.iterator]();
      return { next: () => { const r = it.next(); return r.done ? r : { done: false, value: new Arr([...r.value]) }; } } as Iterator<Value>;
    }
    if (v instanceof Iter) return v.source;
    if (n) this.failedAt = n;
    const what = n && n.type !== "ArrayPattern" ? this.text(n) : v === undefined || v === null ? String(v) : typeof v === "object" ? "object" : `${typeof v} ${String(v)}`;
    throw this.error("TypeError", `${what} is not iterable`);
  }
  values(v: Value, n?: Node): Iterable<Value> {
    const it = this.iterate(v, n);
    return { [Symbol.iterator]: () => it };
  }

  /* ---------- functions ---------- */

  private makeFn(n: any, env: Env, name: string): Fn {
    const fn = new Fn(name);
    fn.node = n;
    fn.env = env;
    if (n.type !== "ArrowFunctionExpression") {
      fn.proto = new Obj(this.objectProto);
      fn.proto.ctor = fn;
    }
    return fn;
  }

  private makeClass(n: any, outer: Env, name: string): Fn {
    const env = n.id ? new Env(outer) : outer;
    const cls = new Fn(name);
    cls.isClass = true;
    cls.env = env;
    cls.proto = new Obj(this.objectProto);
    cls.proto.ctor = cls;
    cls.home = cls.proto;
    if (n.superClass) {
      const base = this.eval(n.superClass, outer);
      if (!(base instanceof Fn) || !base.proto) {
        if (base instanceof Fn && base.construct) throw new LimitReached(`Extending ${base.name} isn't supported yet`);
        this.failedAt = n.superClass;
        throw this.error("TypeError", `Class extends value ${inspect(base)} is not a constructor or null`);
      }
      cls.superclass = base;
      cls.proto.proto = base.proto;
    }
    if (n.id) env.vars.set(n.id.name, cls);
    const statics: any[] = [];
    for (const m of n.body.body) {
      if (m.type === "PropertyDefinition") { (m.static ? statics : cls.fields).push(m); continue; }
      if (m.kind === "constructor") { cls.node = m.value; continue; }
      const key = String(this.propertyKey(m, env)), fn = this.makeFn(m.value, env, key.replace("\0", ""));
      fn.home = m.static ? null : cls.proto;
      (m.static ? cls : cls.proto).props.set(key, m.kind === "get" ? new Getter(fn) : fn);
    }
    for (const f of statics) this.field(f, cls, cls);
    return cls;
  }

  private field(f: any, self: Obj | Fn, cls: Fn): void {
    const env = new Env(cls.env);
    env.vars.set("this", self);
    env.vars.set("\0fn", cls);
    const key = String(this.propertyKey(f, env)), before = this.enter(f, f);
    this.rec.set(self, self.props, key, f.value ? this.evalNamed(f.value, env, key.replace("\0", "")) : undefined);
    this.nesting = before;
  }

  construct(fn: Fn, args: Value[], site: Node | null): Value {
    if (fn.construct) return fn.construct(this, args);
    // Native ancestors (errors) decide what kind of object this is.
    let root: Fn | null = fn;
    while (root && !root.construct) root = root.superclass;
    const self = new Obj(fn.proto);
    self.isError = !!root;
    const result = this.initialise(fn, self, args, site);
    return isObject(result) ? result : self;
  }

  /** Run one class level's constructor on an object that already exists. */
  private initialise(cls: Fn, self: Obj, args: Value[], site: Node | null): Value {
    if (cls.construct) { // reached the native Error at the bottom of the chain
      if (args[0] !== undefined) this.rec.set(self, self.props, "message", this.toText(args[0]));
      return undefined;
    }
    if (cls.superclass && !cls.node) {
      this.initialise(cls.superclass, self, args, site);
      for (const f of cls.fields) this.field(f, self, cls);
      return undefined;
    }
    if (!cls.superclass) for (const f of cls.fields) this.field(f, self, cls);
    return cls.node ? this.invoke(cls, self, args, site, `new ${cls.name}`, !!cls.superclass) : undefined;
  }

  private callSuper(n: any, env: Env): Value {
    const holder = this.lookup("\0fn", env)!, cls = holder.vars.get("\0fn") as Fn;
    const self = holder.vars.get("\0self") as unknown as Obj;
    const args = this.args(n.arguments, env);
    if (holder.vars.get("this") !== UNSET) throw this.error("ReferenceError", "Super constructor may only be called once");
    this.initialise(cls.superclass!, self, args, n);
    this.rec.set(holder.lineage, holder.vars, "this", self);
    for (const f of cls.fields) this.field(f, self, cls);
    return undefined;
  }

  call(fn: Fn, self: Value, args: Value[], site: Node | null = null): Value {
    if (fn.native) {
      try { return fn.native(this, self, args); } catch (e) { if (site) this.failedAt ??= site; throw e; }
    }
    return this.invoke(fn, self, args, site, fn.name || "(anonymous)", false);
  }

  /** Account for running `n` one level deeper; returns the level to go back to. */
  private enter(n: any, site: Node | null): number {
    const before = this.nesting;
    if (before + NATIVE_COST + nestingOf(n) > MAX_NESTING) {
      this.failedAt = site;
      this.tooDeep = this.error("RangeError", "Maximum call stack size exceeded");
      throw this.tooDeep;
    }
    this.nesting = before + NATIVE_COST + nestingOf(n);
    return before;
  }

  private invoke(fn: Fn, self: Value, args: Value[], site: Node | null, name: string, derived: boolean): Value {
    const before = this.enter(fn.node, site), n = fn.node, env = new Env(fn.env);
    if (n.type !== "ArrowFunctionExpression") {
      env.vars.set("this", derived ? UNSET : self);
      env.vars.set("\0fn", fn);
      if (derived) env.vars.set("\0self", self);
    }
    for (const p of n.params) for (const name of names(p)) env.vars.set(name, UNSET);
    this.rec.push({ name, env, base: env, fn, site });
    n.params.forEach((p: any, i: number) => {
      if (p.type === "RestElement") this.bind(p.argument, new Arr(args.slice(i)), env, "init");
      else this.bind(p, args[i], env, "init");
    });
    let result: Value;
    if (n.body.type === "BlockStatement") {
      this.hoistVars(n.body.body, env);
      const c = this.block(n.body.body, env);
      if (c?.type === "return") result = c.value;
    } else {
      this.rec.step(n.body);
      result = this.eval(n.body, env);
      this.rec.step(n.body, "return", result);
    }
    if (derived && !isObject(result)) this.readThis(env); // complains if super() was never called
    this.rec.pop();
    this.nesting = before;
    return result;
  }

  /** Validate a callback argument and return a plain function that calls it. */
  callback(fn: Value): (...args: Value[]) => Value {
    if (!(fn instanceof Fn) || fn.isClass) throw this.error("TypeError", `${isObject(fn) || fn === undefined || fn === null ? "" : typeof fn + " "}${inspect(fn)} is not a function`);
    return (...args) => this.call(fn, undefined, args);
  }

  /* ---------- conversions ---------- */

  toPrimitive(v: Value, hint: "default" | "number" | "string" = "default"): Primitive {
    if (!isObject(v)) return v;
    if (v instanceof Obj) {
      for (const m of hint === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"]) {
        const f = this.lookupProp(v, m, v);
        if (f instanceof Fn) {
          const r = this.call(f, v, []);
          if (!isObject(r)) return r;
        }
      }
      return v.isError ? errorText(v) : "[object Object]";
    }
    if (v instanceof Arr) return this.joinArray(v, ",", []);
    if (v instanceof Fn) return v.node && !v.isClass ? this.source.slice(v.node.start, v.node.end) : `function ${v.name}() { [native code] }`;
    return v instanceof MapVal ? "[object Map]" : v instanceof SetVal ? "[object Set]" : "[object Iterator]";
  }
  joinArray(a: Arr, sep: string, seen: Arr[]): string {
    if (seen.includes(a)) return "";
    const path = [...seen, a];
    const s = a.items.map((x) => (x === null || x === undefined ? "" : x instanceof Arr ? this.joinArray(x, ",", path) : this.toText(x))).join(sep);
    this.checkSize(s.length, "string");
    return s;
  }
  toText(v: Value): string { return String(this.toPrimitive(v, "string")); }
  toNumber(v: Value): number { return Number(this.toPrimitive(v, "number")); }
  toKey(v: Value): string { return typeof v === "string" ? v : this.toText(v); }
}

/** Host frames a call goes through besides its own syntax, e.g. in callbacks from map(). */
const NATIVE_COST = 4;
const nestingCache = new WeakMap<object, number>();
function nestingOf(n: any): number {
  let d = nestingCache.get(n);
  if (d === undefined) nestingCache.set(n, d = 1 + Math.max(0, ...children(n).map((c) => (/Function|Class/.test(c.type) ? 1 : nestingOf(c)))));
  return d;
}
const SKIP = Symbol("skip");
const plain = (v: Value | typeof SKIP): Value => (v === SKIP ? undefined : v as Value);
export const truthy = (v: Value): boolean => !!v;
export const isIndex = (k: string): boolean => /^(0|[1-9]\d{0,9})$/.test(k);
const decides = (op: string, v: Value) => (op === "&&" ? !truthy(v) : op === "||" ? truthy(v) : v !== null && v !== undefined);
const continues = (c: Completion, label: string | null) => c!.type === "continue" && (!(c as any).label || (c as any).label === label);
/** What a loop reports after its body ended it: an unlabelled break is finished here. */
const leave = (c: Completion): Completion => (c!.type === "break" && !(c as any).label ? null : c);
const scoped = (s: any) => (s.type === "VariableDeclaration" && s.kind !== "var") || s.type === "ClassDeclaration" || s.type === "FunctionDeclaration";
/** The part of a loop or class before its body. */
const header = (n: any) => ({ type: n.type, start: n.start, end: n.body.start - 1, loc: n.loc }) as Node;
const arity = (n: any) => { const i = n.params.findIndex((p: any) => p.type !== "Identifier" && !/^(Object|Array)Pattern$/.test(p.type)); return i < 0 ? n.params.length : i; };

/** Every name a pattern binds. */
export function names(p: any): string[] {
  switch (p?.type) {
    case "Identifier": return [p.name];
    case "AssignmentPattern": return names(p.left);
    case "RestElement": return names(p.argument);
    case "ArrayPattern": return p.elements.flatMap(names);
    case "ObjectPattern": return p.properties.flatMap((q: any) => names(q.type === "RestElement" ? q.argument : q.value));
  }
  return [];
}
