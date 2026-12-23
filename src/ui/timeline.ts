/** The whole run at a glance: call depth as a silhouette, with marks for output, breakpoints and changes. */
import type { Trace } from "../lang/trace.ts";

const PAD = 8;

export class Timeline {
  onSeek = (_step: number) => {};
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private trace: Trace | null = null;
  private step = 0;
  private marks: number[] = [];
  private stops: number[] = [];
  private profile: number[] = [];

  constructor(root: HTMLElement) {
    this.root = root;
    this.canvas = root.querySelector("canvas")!;
    const seek = (ev: PointerEvent) => {
      const box = root.getBoundingClientRect(), last = this.last;
      if (this.trace) this.onSeek(Math.round(Math.max(0, Math.min(1, (ev.clientX - box.left - PAD) / (box.width - 2 * PAD))) * last));
    };
    root.addEventListener("pointerdown", (ev) => { if (!ev.button) { root.setPointerCapture(ev.pointerId); seek(ev); } });
    root.addEventListener("pointermove", (ev) => { if (root.hasPointerCapture(ev.pointerId)) seek(ev); });
    new ResizeObserver(() => { this.profile = []; this.draw(); }).observe(root);
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.draw());
  }
  private get last(): number { return Math.max(1, (this.trace?.steps.length ?? 1) - 1); }

  load(trace: Trace | null): void { this.trace = trace; this.profile = []; }
  show(step: number, marks: number[], stops: number[], text: string): void {
    Object.assign(this, { step, marks, stops });
    this.root.setAttribute("aria-valuemax", String(this.trace?.steps.length ?? 1));
    this.root.setAttribute("aria-valuenow", String(step + 1));
    this.root.setAttribute("aria-valuetext", text);
    this.draw();
  }

  private draw(): void {
    const { width: w, height: h } = this.root.getBoundingClientRect(), scale = devicePixelRatio || 1, g = this.canvas.getContext("2d")!;
    if (this.canvas.width !== Math.round(w * scale) || this.canvas.height !== Math.round(h * scale)) {
      this.canvas.width = Math.round(w * scale);
      this.canvas.height = Math.round(h * scale);
    }
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.clearRect(0, 0, w, h);
    const css = getComputedStyle(document.documentElement), color = (name: string) => css.getPropertyValue(name);
    const trace = this.trace, inner = w - 2 * PAD, top = 12, base = h - 9;
    g.fillStyle = color("--line");
    g.fillRect(PAD, base, inner, 1);
    if (!trace) return;
    const at = (step: number) => PAD + (step / this.last) * inner;
    if (!this.profile.length) {
      const columns = Math.max(1, Math.floor(inner)), profile = Array(columns).fill(0);
      trace.steps.forEach((s, i) => { const c = Math.min(columns - 1, Math.floor((i / this.last) * columns)); profile[c] = Math.max(profile[c], s.depth); });
      for (let i = 1; i < columns; i++) profile[i] ||= profile[i - 1]; // fewer steps than pixels
      this.profile = profile;
    }
    const deepest = Math.max(2, ...this.profile);
    for (const [name, to] of [["--wave", Infinity], ["--now-soft", at(this.step)]] as const) {
      g.fillStyle = color(name);
      this.profile.forEach((d, i) => { if (PAD + i < to) g.fillRect(PAD + i, base - (d / deepest) * (base - top), 1, (d / deepest) * (base - top)); });
    }
    const last = trace.steps.at(-1)!;
    if (last.kind === "error") { g.fillStyle = color("--bad"); g.fillRect(w - PAD - 2, top, 3, base - top); }
    g.fillStyle = color("--muted");
    let drawn = -9;
    const total = trace.rec.ops;
    for (const op of this.prints(total)) { const x = at(op); if (x - drawn >= 2) { g.fillRect(x - 0.5, base + 2, 1.5, 5); drawn = x; } }
    g.fillStyle = color("--now");
    for (const s of thin(this.stops, at)) { g.beginPath(); g.arc(at(s), base, 2.5, 0, 7); g.fill(); }
    g.fillStyle = color("--follow");
    for (const s of thin(this.marks, at)) { const x = at(s); g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 4, 5); g.lineTo(x, 10); g.lineTo(x - 4, 5); g.fill(); }
    g.fillStyle = color("--now");
    const x = at(this.step);
    g.fillRect(x - 1, 8, 2, h - 12);
    g.beginPath(); g.moveTo(x - 6, 3); g.lineTo(x + 6, 3); g.lineTo(x, 12); g.fill();
  }

  private printed: { trace: Trace; steps: number[] } | null = null;
  private prints(ops: Trace["rec"]["ops"]): number[] {
    if (this.printed?.trace !== this.trace) this.printed = { trace: this.trace!, steps: ops.flatMap((o) => (o.t === "print" ? [o.line.step] : [])) };
    return this.printed!.steps;
  }
}

/** Drop marks that would land on the same spot. */
function thin(steps: number[], at: (s: number) => number): number[] {
  let last = -9;
  return steps.filter((s) => { const x = at(s); if (x - last < 2) return false; last = x; return true; });
}
