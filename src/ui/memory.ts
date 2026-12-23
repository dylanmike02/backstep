/** Draws a View: call stack on the left, heap boxes on the right, arrows between them. */
import type { Target } from "../lang/trace.ts";
import type { Box, Cell, Entry, FrameView, View } from "../view.ts";
import { el } from "./dom.ts";

const SVG = "http://www.w3.org/2000/svg";
const MAX_FRAMES = 14;
const BAR_HEIGHT = 56;

export const sameTarget = (a: Target | null, b: Target) => !!a && a.owner === b.owner && a.key === b.key;

export class Memory {
  onPick = (_target: Target) => {};
  private readonly root: HTMLElement;
  private targets = new WeakMap<Element, Target>();
  private followed: Target | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    root.addEventListener("click", (ev) => {
      const target = this.targets.get((ev.target as Element).closest(".entry")!);
      if (target) this.onPick(target);
    });
  }

  message(text: string): void { this.root.replaceChildren(el("p", { className: "hint" }, text)); }

  render(view: View, followed: Target | null): void {
    this.followed = followed;
    const focus = (document.activeElement as HTMLElement | null)?.dataset?.key;
    const skipped = Math.max(0, view.frames.length - MAX_FRAMES);
    const frames = view.frames.map((f, i) => (i > 0 && i <= skipped ? null : this.frame(f, i, i === view.frames.length - 1)));
    if (skipped) frames.splice(1, skipped, el("p", { className: "more" }, `${skipped} more calls`));
    const stack = el("div", { className: "stack" }, ...frames);
    const boxes = new Map(view.order.map((id) => [id, this.box(view.boxes.get(id)!)]));
    const heap = el("div", { className: "heap" }, ...boxes.values());
    if (view.hiddenBoxes) heap.append(el("p", { className: "more" }, `${view.hiddenBoxes} more objects not shown`));
    const svg = document.createElementNS(SVG, "svg");
    svg.innerHTML = '<defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 1 7 4 0 7z"/></marker></defs>';
    const canvas = el("div", { className: "canvas" }, stack, heap, svg);
    const { scrollLeft, scrollTop } = this.root;
    this.root.replaceChildren(canvas);
    this.place(view, boxes, heap);
    this.arrows(canvas, svg);
    this.root.scrollTo(scrollLeft, scrollTop);
    if (view.frames.length > 1) {
      // Keep the running call in sight as the stack grows.
      const top = stack.lastElementChild!.getBoundingClientRect(), box = this.root.getBoundingClientRect();
      if (top.bottom > box.bottom) this.root.scrollTop += top.bottom - box.bottom + 16;
      else if (top.top < box.top) this.root.scrollTop += top.top - box.top - 16;
    }
    if (focus) this.root.querySelector<HTMLElement>(`[data-key="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  private frame(f: FrameView, i: number, top: boolean): HTMLElement {
    return el("div", { className: "frame" + (top ? " top" : "") },
      el("h3", {}, f.name),
      ...f.entries.map((e) => this.entry(e, `f${i}:${e.name}`)),
      ...(f.captured.length ? [el("p", {}, "from outside"), ...f.captured.map((e) => this.entry(e, `c${i}:${e.name}`))] : []),
      f.returns && el("div", { className: "returns" }, "returns ", value(f.returns)));
  }

  private entry(e: Entry, key: string, label = e.name): HTMLButtonElement {
    const b = el("button", { type: "button", className: "entry" + (e.changed ? " changed" : "") + (sameTarget(this.followed, e.target) ? " followed" : ""), title: "Follow this value through time" },
      e.keyCell ? value(e.keyCell, "name") : label ? el("span", { className: "name" }, label) : null, value(e.cell, "value"));
    b.dataset.key = key;
    this.targets.set(b, e.target);
    return b;
  }

  private box(b: Box): HTMLElement {
    const root = el("div", { className: "box" }, el("h3", {}, b.title));
    root.dataset.box = String(b.id);
    if (b.rows) root.append(this.grid(b));
    else if (b.kind === "array") {
      if (b.entries.length || b.pointers.length) root.append(el("div", { className: "cells" }, ...b.entries.map((e, i) => el("div", { className: "slot" },
        b.max !== undefined && bar(+e.cell.text / b.max),
        this.entry(e, `b${b.id}:${i}`, ""),
        el("div", { className: "index" }, e.name),
        b.pointers.length > 0 && el("div", { className: "pointers" }, b.pointers.filter((p) => p.index === i).map((p) => p.name).join(" "))))));
      const outside = b.pointers.filter((p) => p.index < 0 || p.index >= b.entries.length);
      if (outside.length) root.append(el("p", { className: "more" }, outside.map((p) => `${p.name} = ${p.index}`).join(", ") + (outside.some((p) => p.index < b.entries.length + b.hidden && p.index >= 0) ? "" : ", outside the array")));
    } else root.append(...b.entries.map((e, i) => this.entry(e, `b${b.id}:${i}`)));
    if (b.hidden) root.append(el("p", { className: "more" }, `${b.hidden} more`));
    return root;
  }

  private grid(b: Box): HTMLElement {
    return el("table", { className: "grid" }, ...b.rows!.map((row, r) => {
      const here = b.pointers.filter((p) => p.index === r), columns = new Set(row.pointers.map((p) => p.index));
      const tr = el("tr", {}, el("th", {}, here.map((p) => p.name).join(" ")), ...row.entries.map((e, c) =>
        el("td", { className: columns.has(c) ? "at" : "" }, this.entry(e, `b${row.id}:${c}`, ""))));
      tr.dataset.box = String(row.id);
      return tr;
    }));
  }

  /** Children go to the right of whatever refers to them first, so lists run across and trees fan out. */
  private place(view: View, boxes: Map<number, HTMLElement>, heap: HTMLElement): void {
    // Read every size before writing any position: alternating would force a layout per box.
    const size = new Map([...boxes].map(([id, e]) => [id, [e.offsetWidth, e.offsetHeight] as const]));
    const seen = new Set<number>();
    let width = 0;
    const put = (id: number, x: number, y: number): number => {
      seen.add(id);
      const [w, h] = size.get(id)!;
      const below = view.boxes.get(id)!.children.filter((c) => boxes.has(c));
      let bottom = y, placed = 0;
      for (const c of below) if (!seen.has(c)) { bottom = put(c, x + w + 44, bottom) + 14; placed++; }
      if (placed) bottom -= 14;
      const top = placed > 1 ? Math.max(y, y + (bottom - y - h) / 2) : y;
      const node = boxes.get(id)!;
      node.style.left = x + "px";
      node.style.top = top + "px";
      width = Math.max(width, x + w);
      return Math.max(bottom, top + h);
    };
    let y = 0;
    for (const id of view.order) if (!seen.has(id)) y = put(id, 0, y) + 20;
    heap.style.minWidth = width + "px";
    heap.style.minHeight = y + "px";
  }

  private arrows(canvas: HTMLElement, svg: SVGSVGElement): void {
    const base = canvas.getBoundingClientRect(), ends = new Map<string, DOMRect>();
    for (const b of canvas.querySelectorAll<HTMLElement>("[data-box]")) ends.set(b.dataset.box!, b.getBoundingClientRect());
    for (const dot of canvas.querySelectorAll<HTMLElement>("[data-ref]")) {
      const to = ends.get(dot.dataset.ref!);
      if (!to) { dot.title = "Not shown"; continue; }
      const from = dot.getBoundingClientRect();
      const x1 = from.left + from.width / 2 - base.left, y1 = from.top + from.height / 2 - base.top;
      const x2 = to.left - base.left - 1, y2 = to.top - base.top + Math.min(15, to.height / 2);
      const bend = Math.max(28, Math.min(120, Math.abs(x2 - x1) / 2));
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", `M${x1} ${y1}C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`);
      if (dot.closest(".changed, .frame.top")) path.setAttribute("class", "live");
      svg.append(path);
    }
  }
}

function bar(share: number): HTMLElement {
  const b = el("span", { className: "bar" });
  b.style.height = Math.round(share * BAR_HEIGHT) + "px";
  return b;
}

function value(c: Cell, className = ""): HTMLElement {
  if (c.type !== "ref") return el("span", { className: `${className} v-${c.type}` }, c.text);
  const dot = el("span", { className: "dot" });
  dot.dataset.ref = String(c.ref);
  return el("span", { className }, dot);
}
