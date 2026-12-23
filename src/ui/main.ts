import { EXAMPLES } from "../examples.ts";
import { inspect } from "../lang/format.ts";
import { CodeError, type Target, type Trace, history, run } from "../lang/trace.ts";
import { buildView, describe } from "../view.ts";
import { byId, el } from "./dom.ts";
import { Editor, type Mark } from "./editor.ts";
import { Memory, sameTarget } from "./memory.ts";
import { decode, encode } from "./share.ts";
import { Timeline } from "./timeline.ts";

const editor = new Editor(byId("editor")), memory = new Memory(byId("memory")), timeline = new Timeline(byId("timeline"));
const problem = byId("problem"), status = byId("status"), embedded = new URLSearchParams(location.search).has("embed");
const STORE = "backstep:code";

let trace: Trace | null = null;
let step = 0;
let follow: { target: Target; name: string; at: number[] } | null = null;
let stops: number[] = [];
let playing = 0;

/* ---------- running ---------- */

/** Record the program afresh; `at` picks the step to show, or a share of the run when below 1. */
function load(at: number): void {
  pause();
  follow = null;
  try {
    trace = run(editor.value);
  } catch (e) {
    trace = null;
    timeline.load(null);
    timeline.show(0, [], [], "");
    for (const b of byId("buttons").children) (b as HTMLButtonElement).disabled = true;
    byId("memory").classList.add("stale");
    byId("console").replaceChildren();
    renderFollow();
    status.textContent = byId("count").textContent = "";
    const known = e instanceof CodeError;
    if (known) editor.show([{ start: e.start, end: e.end, kind: "error" }], false);
    else console.error(e);
    report(known ? `Line ${lineOf(e.start)}: ${e.message}` : "Backstep itself failed on this program. Please report it as a bug.");
    return;
  }
  byId("memory").classList.remove("stale");
  timeline.load(trace);
  findStops();
  // Create the output list once per run; later steps only change which lines are dimmed.
  const lines = trace.rec.ops.flatMap((o) => (o.t === "print" ? [o.line] : []));
  byId("console").replaceChildren(...lines.slice(0, 1000).map((l) => {
    const b = el("button", { type: "button", className: l.kind, title: "Go to where this was printed" }, l.text || " ");
    b.onclick = () => go(l.step);
    return b;
  }), ...(lines.length > 1000 ? [el("button", { type: "button", disabled: true }, `${lines.length - 1000} more lines`)] : []));
  const last = trace.steps.length - 1, end = trace.steps[last];
  if (end.kind === "error") report(`Line ${lineOf(end.node.start)}: ${end.value}${trace.notice ? ". " + trace.notice : ""}`, last);
  else if (trace.notice) report(`${trace.notice}. Everything up to that point is recorded.`, last);
  else problem.hidden = true;
  go(at > 0 && at < 1 ? Math.round(at * last) : at, false);
}

function report(text: string, at?: number): void {
  problem.replaceChildren(text);
  if (at !== undefined) problem.append(el("button", { type: "button", onclick: () => go(at) }, "Go there"));
  problem.hidden = false;
}

const lineOf = (pos: number) => editor.value.slice(0, pos).split("\n").length;

function findStops(): void {
  stops = [];
  if (!trace || !editor.breakpoints.size) return;
  trace.steps.forEach((s, i) => { if (s.kind === "run" && editor.breakpoints.has((s.node.loc as any)?.start.line)) stops.push(i); });
}

/* ---------- showing one moment ---------- */

function go(to: number, reveal = true): void {
  if (!trace) return;
  step = Math.max(0, Math.min(trace.steps.length - 1, to));
  trace.rec.seek(step);
  const now = trace.steps[step], stack = trace.rec.stack;
  const marks: Mark[] = stack.flatMap((f): Mark[] => (f.site ? [{ start: f.site.start, end: f.site.end, kind: "caller" }] : []));
  marks.push({ start: now.node.start, end: now.node.end, kind: now.kind === "error" ? "error" : "now" });
  editor.show(marks, reveal);
  memory.render(buildView(trace, step), follow?.target ?? null);

  const name = stack.at(-1)?.name, line = lineOf(now.node.start);
  status.className = now.kind;
  status.textContent = now.kind === "error" ? String(now.value)
    : now.kind === "end" ? (trace.notice ? trace.notice : "Finished")
      : now.kind === "return" ? `${name} returns ${inspect(now.value)}` : `Line ${line}${name ? ` in ${name}` : ""} runs next`;
  byId("count").textContent = `Step ${(step + 1).toLocaleString("en-US")} of ${trace.steps.length.toLocaleString("en-US")}`;
  timeline.show(step, follow?.at ?? [], stops, `Step ${step + 1}, ${status.textContent}`);

  const printed = trace.rec.output.length, rows = byId("console").children;
  for (let i = 0; i < rows.length; i++) rows[i].classList.toggle("future", i >= printed);
  if (reveal && printed && printed <= rows.length) (rows[printed - 1] as HTMLElement).scrollIntoView({ block: "nearest" });
  renderFollow();
  updateButtons();
}

/** The nearest step in a direction that is not inside a deeper call. */
function over(direction: 1 | -1): number {
  const steps = trace!.steps, depth = steps[step].depth;
  let i = step + direction;
  while (i > 0 && i < steps.length - 1 && steps[i].depth > depth) i += direction;
  return i;
}
const before = (list: number[]) => list.findLast((s) => s < step), after = (list: number[]) => list.find((s) => s > step);

/* ---------- following a value ---------- */

memory.onPick = (target) => {
  if (!trace) return;
  follow = follow && sameTarget(follow.target, target) ? null : { target, name: describe(trace.rec.stack, target), at: history(trace, target) };
  go(step, false);
};

function renderFollow(): void {
  const bar = byId("follow");
  bar.hidden = !follow;
  if (!follow) return;
  const { name, at } = follow, had = bar.contains(document.activeElement) ? [...bar.children].indexOf(document.activeElement!) : -1;
  const button = (label: string, to: number | undefined) => el("button", { type: "button", disabled: to === undefined, onclick: () => go(to!) }, label);
  // A step in the list is the first one after a change, so the statement before it made the change.
  const cause = at.includes(step) && step > 0 ? `, just now by line ${lineOf(trace!.steps[step - 1].node.start)}` : "";
  const times = at.length === 0 ? "never changes" : at.length === 1 ? "changes once" : `changes ${at.length.toLocaleString("en-US")} times`;
  bar.replaceChildren(el("code", {}, name), times + cause,
    button("Previous change", before(at)), button("Next change", after(at)),
    el("button", { type: "button", onclick: () => { follow = null; go(step, false); } }, "Stop following"));
  if (had >= 0) (bar.children[had] as HTMLElement).focus();
}

/* ---------- transport ---------- */

const icon = (d: string) => { const s = el("span"); s.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`; return s.firstElementChild!; };
const PLAY = "M4 2l10 6-10 6z", PAUSE = "M4 2h3v12H4zM9 2h3v12H9z";
interface Control { label: string; path: string; run: () => void; off: () => boolean }
const atStart = () => !trace || step === 0, atEnd = () => !trace || step === trace.steps.length - 1;
const CONTROLS: Control[] = [
  { label: "To the start (Home)", path: "M2 2h2v12H2zM14 2v12L5 8z", run: () => go(0), off: atStart },
  { label: "Previous breakpoint", path: "M12 2v12L4 8zM1.5 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0", run: () => go(before(stops)!), off: () => before(stops) === undefined },
  { label: "Back, skipping calls (Shift+Left)", path: "M8 3v4c4 0 6 2 6 6h-2c0-3-1-4-4-4v4L2 8z", run: () => go(over(-1)), off: atStart },
  { label: "Back one step (Left)", path: "M12 2v12L3 8z", run: () => go(step - 1), off: atStart },
  { label: "Play (Space)", path: PLAY, run: () => (playing ? pause() : play()), off: () => !trace },
  { label: "Forward one step (Right)", path: "M4 2v12l9-6z", run: () => go(step + 1), off: atEnd },
  { label: "Forward, skipping calls (Shift+Right)", path: "M8 3v4c-4 0-6 2-6 6h2c0-3 1-4 4-4v4l6-5z", run: () => go(over(1)), off: atEnd },
  { label: "Next breakpoint", path: "M4 2v12l8-6zM10.5 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0", run: () => go(after(stops)!), off: () => after(stops) === undefined },
  { label: "To the end (End)", path: "M12 2h2v12h-2zM2 2v12l9-6z", run: () => go(trace!.steps.length - 1), off: atEnd },
];
const buttons = CONTROLS.map((c) => el("button", { type: "button", title: c.label, ariaLabel: c.label, onclick: () => { if (c.path !== PLAY) pause(); c.run(); } }, icon(c.path)));
byId("buttons").append(...buttons);
function updateButtons(): void {
  CONTROLS.forEach((c, i) => {
    buttons[i].disabled = c.off();
    if (c.label.includes("breakpoint")) buttons[i].hidden = !editor.breakpoints.size;
  });
  const b = buttons[4], label = playing ? "Pause (Space)" : "Play (Space)";
  if (b.title !== label) { b.title = b.ariaLabel = label; b.replaceChildren(icon(playing ? PAUSE : PLAY)); }
}

function play(): void {
  if (!trace) return;
  if (atEnd()) go(0);
  let last = performance.now(), owed = 0;
  const frame = (now: number) => {
    owed += ((now - last) / 1000) * +byId<HTMLSelectElement>("speed").value;
    last = now;
    const whole = Math.floor(owed);
    owed -= whole;
    if (whole) {
      const stop = stops.find((s) => s > step && s <= step + whole);
      go(stop ?? step + whole);
      if (stop !== undefined || atEnd()) { pause(); return; }
    }
    playing = requestAnimationFrame(frame);
  };
  playing = requestAnimationFrame(frame);
  updateButtons();
}
function pause(): void {
  cancelAnimationFrame(playing);
  playing = 0;
  updateButtons();
}

timeline.onSeek = (s) => { pause(); go(s); };
document.addEventListener("keydown", (ev) => {
  const on = ev.target as HTMLElement;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || /^(TEXTAREA|INPUT|SELECT)$/.test(on.tagName) || byId<HTMLDialogElement>("sharing").open) return;
  if (ev.key === " " && on.tagName === "BUTTON") return;
  const control = { Home: 0, ArrowLeft: ev.shiftKey ? 2 : 3, " ": 4, ArrowRight: ev.shiftKey ? 6 : 5, End: 8 }[ev.key];
  if (control === undefined) return;
  ev.preventDefault();
  if (!buttons[control].disabled) { if (control !== 4) pause(); CONTROLS[control].run(); }
});

/* ---------- program sources ---------- */

const examples = byId<HTMLSelectElement>("examples");
examples.append(el("option", { value: "" }, "Your own code"), ...EXAMPLES.map((e) => el("option", { value: e.id }, e.name)));
examples.onchange = () => {
  const e = EXAMPLES.find((x) => x.id === examples.value);
  forgetLink();
  if (e) { editor.value = e.code; load(e.at); }
  else { editor.value = recall() ?? ""; load(0); }
};
/** Forget a shared program in the address bar once something else is shown. */
function forgetLink(): void { if (location.hash) window.history.replaceState(null, "", location.pathname + location.search); }
function recall(): string | null { try { return localStorage.getItem(STORE); } catch { return null; } }

let typing: ReturnType<typeof setTimeout>;
editor.onInput = () => {
  examples.value = "";
  forgetLink();
  if (!embedded) try { localStorage.setItem(STORE, editor.value); } catch { /* private mode: it just is not remembered */ }
  clearTimeout(typing);
  typing = setTimeout(() => load(step), 250);
};
editor.onBreakpoints = () => { findStops(); go(step, false); };

async function open(): Promise<void> {
  const shared = await decode(location.hash);
  if (shared) {
    examples.value = "";
    editor.value = shared.code;
    load(shared.step);
  } else {
    const own = embedded ? null : recall();
    examples.value = own ? "" : EXAMPLES[0].id;
    editor.value = own || EXAMPLES[0].code;
    load(own ? 0 : EXAMPLES[0].at);
    if (location.hash.includes("code=")) report("This link is damaged or incomplete, so its program could not be opened.");
  }
}
addEventListener("hashchange", open);

/* ---------- sharing ---------- */

const dialog = byId<HTMLDialogElement>("sharing"), link = byId<HTMLInputElement>("link"), embed = byId<HTMLInputElement>("embed");
byId("share").onclick = async () => {
  pause();
  const hash = await encode(editor.value, step), page = location.origin + location.pathname;
  link.value = `${page}#${hash}`;
  embed.value = `<iframe src="${page}?embed#${hash.replaceAll("&", "&amp;")}" width="100%" height="560" style="border:1px solid #ccc;border-radius:8px" title="Backstep"></iframe>`;
  byId("copied").textContent = "";
  dialog.showModal();
};
for (const [id, field, done] of [["copy-link", link, "Link copied"], ["copy-embed", embed, "Embed code copied"]] as const) {
  byId(id).onclick = async () => {
    try {
      await navigator.clipboard.writeText(field.value);
      byId("copied").textContent = done;
    } catch {
      field.select();
      byId("copied").textContent = "Press Ctrl+C or Cmd+C to copy";
    }
  };
}
if (embedded) {
  document.body.classList.add("embedded");
  const a = byId<HTMLAnchorElement>("open");
  a.hidden = false;
  a.onpointerdown = a.onfocus = async () => { a.href = `${location.pathname}#${await encode(editor.value, step)}`; };
  a.href = location.pathname;
}

open();
