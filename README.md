# Backstep

**A time-travel debugger for JavaScript algorithms, in your browser.** Paste some code, then drag through its whole
run, forwards and backwards. Every variable, array, object and call is drawn as it was at that moment.

### [Try it →](https://dylanmike02.github.io/backstep/)

![Scrubbing back and forth through quicksort, then following one array slot through its changes](docs/demo.gif)

- **Ask a value where it came from.** Click any variable or array slot. The timeline marks every moment it changed, and
  "Previous change" takes you to the line responsible.
- **See the algorithm, not only its variables.** Index variables point into the arrays they index, numbers become bars,
  nested arrays become grids, and linked objects are laid out as lists and trees.
- **Crash first, look later.** When a program throws or loops forever, everything up to that point is recorded. Go to the
  end and step back.
- **Share a moment.** A link holds the program and the exact step, so "look what happens here" is one URL. There is an
  embed code for blog posts and course notes.
- **Nothing to install, nothing uploaded.** Programs run in an interpreter inside the page, and shared code stays in the
  part of the link that browsers do not send to servers.

![A binary search tree being walked, dark theme](docs/tree.png)

## Keys

| Key | |
|---|---|
| `←` `→` | One step back or forward |
| `Shift` + `←` `→` | The same, skipping over function calls |
| `Space` | Play or pause |
| `Home` `End` | Start or end of the run |
| Click a line number | Breakpoint; two buttons for jumping between hits appear |

## What it runs

Ordinary modern JavaScript: closures, classes with inheritance and private fields, destructuring, spread, optional chaining,
exceptions, labels, `Map`, `Set`, `Math`, `JSON` and most array and string methods.

Not supported yet: `async`, generators, regular expressions, setters, tagged templates, `Date`, timers, modules and the DOM.
Backstep names the feature it lacks instead of guessing.

Known differences from a browser:

- Runs stop at 100,000 steps, about 400 nested calls, or arrays above 100,000 items.
- `Math.random()` gives the same numbers on every run, so that a run can be repeated and shared.
- Empty array slots, as in `Array(3)`, are filled with `undefined`.
- `sort()` with a comparison function shows its calls, and the array changes once at the end.

## How it works

```
code ─► acorn (parser) ─► interpreter ─► recorder ─► view ─► page
                          evaluates       undo log     plain data
```

The interpreter walks the syntax tree. Every change to program state goes through the
[recorder](src/lang/recorder.ts), which performs it and notes how to undo it. Moving the playhead applies or reverts
those notes on the program's own objects, so there are no snapshots: a run of 100,000 steps records in about 0.2 s and
rewinds from end to start in about 10 ms when measured on one cloud CPU. The same log answers "when did this last change?".

Two kinds of test do most of the work:

- [semantics](test/semantics.test.ts): programs must print exactly what they print in Node, including error messages, and
  every operator is compared on every pair of value types.
- [history](test/history.test.ts): the state at each step is written down during the run, then revisited in random order
  and compared.

## Development

Needs Node 22.18 or newer.

```sh
npm install
npm run dev      # http://127.0.0.1:5173
npm run check    # types and tests
npm run build    # static site in dist/
```

`dist/` is plain files and works from any static host or subfolder. To add an example, append it to
[src/examples.ts](src/examples.ts); the tests pick it up.

## License

[MIT](LICENSE)
