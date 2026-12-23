/** A small code editor: a transparent textarea over a highlighted copy of its text. */
import { el } from "./dom.ts";

const TOKEN = /(\/\/.*|\/\*[\s\S]*?(?:\*\/|$))|("(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?|`(?:[^`\\]|\\[\s\S])*`?)|\b(\d[\w.]*)|\b(break|case|catch|class|const|continue|default|delete|do|else|extends|false|finally|for|function|get|if|in|instanceof|let|new|null|of|return|static|super|switch|this|throw|true|try|typeof|undefined|var|while)\b/g;
const CLASS = ["", "t-com", "t-str", "t-num", "t-key"];

export interface Mark { start: number; end: number; kind: "now" | "caller" | "error" }

export class Editor {
  readonly breakpoints = new Set<number>();
  onInput = () => {};
  onBreakpoints = () => {};
  private readonly root: HTMLElement;
  private readonly gutter = el("div", { id: "gutter" });
  private readonly highlighted = el("pre", { ariaHidden: "true" });
  private readonly marks = el("pre", { id: "marks", ariaHidden: "true" });
  private readonly input = el("textarea", { spellcheck: false, autocomplete: "off", autocapitalize: "off", ariaLabel: "Program. Press Escape, then Tab, to leave the editor." });
  private leaving = false;

  constructor(root: HTMLElement) {
    this.root = root;
    root.append(this.gutter, el("div", { id: "code" }, this.marks, this.highlighted, this.input));
    this.input.addEventListener("input", () => { this.paint(); this.onInput(); });
    this.input.addEventListener("keydown", (ev) => this.key(ev));
    this.gutter.addEventListener("click", (ev) => {
      const line = [...this.gutter.children].indexOf(ev.target as Element) + 1;
      if (!line) return;
      if (!this.breakpoints.delete(line)) this.breakpoints.add(line);
      this.paintGutter();
      this.onBreakpoints();
    });
  }

  get value(): string { return this.input.value; }
  set value(code: string) {
    this.input.value = code;
    this.breakpoints.clear();
    this.paint();
    this.root.scrollTo(0, 0);
  }

  private key(ev: KeyboardEvent): void {
    // execCommand is the only way to edit a textarea that keeps its undo history.
    const insert = (text: string) => { ev.preventDefault(); document.execCommand("insertText", false, text); };
    if (ev.key === "Tab" && !ev.shiftKey && !this.leaving) insert("  ");
    if (ev.key === "Enter" && !ev.isComposing && !ev.metaKey && !ev.ctrlKey) {
      const before = this.input.value.slice(0, this.input.selectionStart), line = before.slice(before.lastIndexOf("\n") + 1);
      insert("\n" + /^\s*/.exec(line)![0] + (/[{[(]\s*$/.test(line) ? "  " : ""));
    }
    if (ev.key === "}" && this.input.selectionStart === this.input.selectionEnd) {
      const at = this.input.selectionStart, before = this.input.value.slice(0, at);
      if (/(^|\n) {2,}$/.test(before)) { this.input.setSelectionRange(at - 2, at); insert("}"); }
    }
    this.leaving = ev.key === "Escape";
  }

  private paint(): void {
    const code = this.input.value, out: Node[] = [];
    let at = 0;
    for (const m of code.matchAll(TOKEN)) {
      out.push(document.createTextNode(code.slice(at, m.index)), el("span", { className: CLASS[m.findIndex((g, i) => i > 0 && g !== undefined)] }, m[0]));
      at = m.index + m[0].length;
    }
    this.highlighted.replaceChildren(...out, code.slice(at) + "\n");
    this.marks.replaceChildren();
    const lines = code.split("\n").length;
    for (const b of this.breakpoints) if (b > lines) this.breakpoints.delete(b);
    if (this.gutter.childElementCount !== lines) {
      this.gutter.replaceChildren(...Array.from({ length: lines }, (_, i) => el("button", { type: "button", tabIndex: -1, title: "Toggle breakpoint" }, String(i + 1))));
    }
    this.paintGutter();
  }
  private paintGutter(now = 0): void {
    [...this.gutter.children].forEach((b, i) => {
      b.setAttribute("aria-pressed", String(this.breakpoints.has(i + 1)));
      b.classList.toggle("now", i + 1 === now);
    });
  }

  /** Highlight source ranges. They may contain one another; the later one in the list wins. */
  show(marks: Mark[], reveal: boolean): void {
    const code = this.input.value;
    const edges = [...new Set([0, code.length, ...marks.flatMap((m) => [m.start, m.end])])].sort((a, b) => a - b);
    this.marks.replaceChildren(...edges.slice(1).map((end, i) => {
      const start = edges[i], text = code.slice(start, end), mark = marks.findLast((m) => m.start <= start && end <= m.end);
      return mark ? el("mark", { className: mark.kind }, text) : document.createTextNode(text);
    }), "\n");
    const now = marks.findLast((m) => m.kind !== "caller");
    const line = now && now.end > now.start ? code.slice(0, now.start).split("\n").length : 0;
    this.paintGutter(line);
    if (!line || !reveal) return;
    const view = this.root.clientHeight;
    const y = (this.gutter.children[line - 1] as HTMLElement).getBoundingClientRect().top - this.root.getBoundingClientRect().top;
    if (y < 21 || y > view - 63) this.root.scrollTop += y - view / 3;
  }
}
