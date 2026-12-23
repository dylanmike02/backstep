/** Parse, and reject syntax the interpreter does not know, before anything runs. */
import { type Node, type Program, parse as acorn } from "acorn";

export class CodeError extends Error {
  readonly start: number;
  readonly end: number;
  constructor(message: string, start: number, end: number) {
    super(message);
    this.start = start;
    this.end = end;
  }
}

const SUPPORTED = new Set(`Program ExpressionStatement BlockStatement EmptyStatement ReturnStatement LabeledStatement
BreakStatement ContinueStatement IfStatement SwitchStatement SwitchCase ThrowStatement TryStatement CatchClause
WhileStatement DoWhileStatement ForStatement ForInStatement ForOfStatement FunctionDeclaration VariableDeclaration
VariableDeclarator ThisExpression ArrayExpression ObjectExpression Property FunctionExpression UnaryExpression
UpdateExpression BinaryExpression AssignmentExpression LogicalExpression MemberExpression ConditionalExpression
CallExpression NewExpression SequenceExpression ArrowFunctionExpression TemplateLiteral TemplateElement Identifier
Literal SpreadElement RestElement ObjectPattern ArrayPattern AssignmentPattern ClassBody MethodDefinition
PropertyDefinition ClassDeclaration ClassExpression Super ChainExpression PrivateIdentifier`.split(/\s+/));

const MAX_NESTING = 400;

const NAMES: Record<string, string> = {
  ImportDeclaration: "import", ImportExpression: "import()", ExportNamedDeclaration: "export", ExportDefaultDeclaration: "export",
  ExportAllDeclaration: "export", AwaitExpression: "await", YieldExpression: "yield", TaggedTemplateExpression: "Tagged templates",
  DebuggerStatement: "debugger", MetaProperty: "new.target", StaticBlock: "Static blocks", WithStatement: "with",
};

export function children(node: any): Node[] {
  const out: Node[] = [];
  for (const key in node) {
    const v = node[key];
    if (Array.isArray(v)) out.push(...v.filter((x) => x && typeof x.type === "string"));
    else if (v && typeof v.type === "string") out.push(v);
  }
  return out;
}

export function parse(code: string): Program {
  let program: Program;
  try {
    program = acorn(code, { ecmaVersion: 2024, sourceType: "module", locations: true });
  } catch (e: any) {
    if (typeof e.pos !== "number") throw e;
    throw new CodeError(e.message.replace(/ \(\d+:\d+\)$/, ""), e.pos, Math.max(e.pos + 1, e.raisedAt ?? 0));
  }
  const visit = (n: any, depth: number): void => {
    if (depth > MAX_NESTING) throw new CodeError("This code is nested too deeply", n.start, n.end);
    const fail = (what: string) => { throw new CodeError(`${what} isn't supported yet`, n.start, n.end); };
    if (!SUPPORTED.has(n.type)) fail(NAMES[n.type] ?? n.type);
    if (n.async) fail("async");
    if (n.await) fail("for await");
    if (n.generator) fail("A generator function");
    if (n.regex) fail("A regular expression");
    if (n.bigint) fail("BigInt");
    if (n.kind === "set") fail("A setter");
    if (n.type === "UnaryExpression" && n.operator === "void") fail("void");
    children(n).forEach((c) => visit(c, depth + 1));
  };
  visit(program, 0);
  return program;
}
