/** Runtime values. Primitives are represented by themselves; everything else has an identity. */
import type { Node } from "acorn";
import type { Interpreter } from "./interpreter.ts";

export type Primitive = number | string | boolean | null | undefined;
export type Value = Primitive | HeapValue;
export type HeapValue = Arr | Obj | Fn | MapVal | SetVal | Iter;

let nextId = 1;
export const resetIds = () => { nextId = 1; };

abstract class Heap {
  readonly id = nextId++;
}

export class Arr extends Heap {
  readonly items: Value[];
  constructor(items: Value[] = []) { super(); this.items = items; }
}

/** A getter stored in a property slot. */
export class Getter {
  readonly fn: Fn;
  constructor(fn: Fn) { this.fn = fn; }
}

export class Obj extends Heap {
  readonly props = new Map<string, Value | Getter>();
  proto: Obj | null;
  /** On prototypes: the class or function they belong to. */
  ctor: Fn | null = null;
  /** Set on errors, which print differently from plain objects. */
  isError = false;
  constructor(proto: Obj | null = null) { super(); this.proto = proto; }
}

export type Native = (it: Interpreter, self: Value, args: Value[]) => Value;

export class Fn extends Heap {
  name: string;
  readonly props = new Map<string, Value | Getter>();
  proto: Obj | null = null;
  node: any = null;
  env: Env | null = null;
  native: Native | null = null;
  /** Native constructors: called for `new`, and by super() in subclasses. */
  construct: ((it: Interpreter, args: Value[]) => Value) | null = null;
  isClass = false;
  superclass: Fn | null = null;
  fields: any[] = [];
  /** The object a method was defined on, for `super.method()`. */
  home: Obj | null = null;
  constructor(name: string) { super(); this.name = name; }
}

export class MapVal extends Heap {
  readonly entries = new Map<Value, Value>();
}
/** Stored as value -> value, so that maps, sets, objects and scopes share one kind of undo record. */
export class SetVal extends Heap {
  readonly entries = new Map<Value, Value>();
}
export class Iter extends Heap {
  readonly source: Iterator<Value>;
  constructor(source: Iterator<Value>) { super(); this.source = source; }
}

/** Marks a `let` or `const` that exists but has not been initialised yet. */
export const UNSET = { unset: true };
export type Slot = Value | Getter | typeof UNSET;

export class Env {
  readonly vars: Map<string, Slot>;
  readonly consts: Set<string>;
  readonly parent: Env | null;
  /** Each loop iteration gets a copy of its scope; all copies count as the same variables. */
  readonly lineage: Env;
  constructor(parent: Env | null, from?: Env) {
    this.parent = parent;
    this.vars = new Map(from?.vars);
    this.consts = new Set(from?.consts);
    this.lineage = from?.lineage ?? this;
  }
}

export interface Frame {
  name: string;
  env: Env;
  /** The outermost scope that belongs to this call. */
  base: Env;
  fn: Fn | null;
  /** Where the caller was when it made this call. */
  site: Node | null;
}

export const isHeap = (v: unknown): v is HeapValue => v instanceof Heap;
export const isObject = isHeap;
