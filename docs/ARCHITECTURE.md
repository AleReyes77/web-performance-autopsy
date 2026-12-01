# Architecture

Web Performance Autopsy is a TypeScript monorepo with **zero runtime dependencies**. It has three packages and one
idea: *normalize all evidence first, then reason about causes on one clock*.

```
                 ┌───────────────────────────── @web-performance-autopsy/collector ─┐
  URL ──────────▶│ browser.ts → cdp.ts (DevTools pipe) → probe.ts (isolated world)  │
                 │ coverage.ts · presets.ts · collect.ts (runs → median)           │──┐
                 └────────────────────────────────────────────────────────────────┘  │ PageSnapshot
  HAR file ──────────────┐                                                           │ (the evidence)
  Lighthouse / PSI JSON ─┼──▶ importers/ ──▶ normalize.ts (validate, bound, clean) ◀──┘
  snapshot.json ─────────┘                         │
                                                   ▼
                ┌──────────────────────── @web-performance-autopsy/core ───────────────┐
                │ derive.ts   phases of each metric, initiator chains, bandwidth,       │
                │             main-thread time per script, CLS session window           │
                │ analyzers/  21 rules → Findings (evidence, effects, investigation)    │
                │ + plugins   (open core: same interface, community or premium)         │
                │ causal.ts   allocate phases → de-duplicate → score → rank → graph     │
                │ analyze.ts  → AutopsyReport                                           │
                │ compare.ts  before/after, noise, predicted vs measured                │
                │ budget.ts   CI budgets                                                │
                │ render/     text (ASCII waterfall) · markdown · html (SVG, no JS)     │
                └───────────────────────────────────────────────────────────────────────┘
                                                   │
                ┌─────────────── @web-performance-autopsy/cli ──────────────────────────┐
                │ perf-autopsy analyze | collect | compare | rules  (args, plugins, I/O)│
                └───────────────────────────────────────────────────────────────────────┘
```

## Packages

| Package | Runs in | Responsibility |
| --- | --- | --- |
| `core` | Node.js and browsers | Data model, input validation, importers, analyzers, causal engine, comparison, budgets, renderers. No Node APIs, no dependencies. |
| `collector` | Node.js | Finds and launches Chrome/Edge headless, drives it over the DevTools protocol through a pipe, records requests, performance entries and coverage, turns them into a snapshot. |
| `cli` | Node.js | `perf-autopsy` command: argument parsing, plugin loading, reading/writing files, exit codes. `run()` takes its I/O as a parameter so it is fully testable. |

## Data flow

1. **Evidence.** Whatever the source, the result is a `PageSnapshot` (see [DATA-FORMAT.md](DATA-FORMAT.md)): page
   URL, metrics, every request with its timing, initiator, priority and sizes, long tasks with script attribution,
   layout shifts with the moved elements, image facts, DOM size, warnings. All times are milliseconds from the
   navigation start.
2. **Normalization.** `normalize.ts` treats every input as hostile: types are checked, numbers must be finite,
   strings are bounded and stripped of control characters, lists are capped, unknown fields dropped, third-party
   requests marked by site.
3. **Derivation.** `derive.ts` computes, once, what every analyzer needs: the document request, the LCP resource,
   the phases of LCP / FCP / TBT / CLS / load, initiator chains (including "this request was created right after that
   API response"), bytes downloaded in any time window, the observed download speed and main-thread time per script.
4. **Analysis.** Each analyzer returns `Finding`s. A finding says *what* (title, explanation), *why we believe it*
   (evidence), *what it does* (effects: phase, counterfactual estimate, mechanism), *how sure* (confidence) and
   *how to prove it* (investigation). Plugins add analyzers with the same interface.
5. **Causality.** `causal.ts` allocates every phase among the findings that claim it, scales overlapping claims so a
   phase is never explained twice, scores findings, picks the probable bottleneck and builds the causal graph
   (metric ← phase ← cause, plus cause → cause links). See [CAUSAL-MODEL.md](CAUSAL-MODEL.md).
6. **Report.** `AutopsyReport` is plain JSON; the renderers turn it into text, Markdown or HTML.

## Live collection in detail

- `browser.ts` locates Chrome, Edge, Chromium or Brave (or `AUTOPSY_BROWSER`) and starts it with
  `--headless=new --remote-debugging-pipe`, a temporary profile and quiet flags. No TCP port is opened.
- `cdp.ts` speaks the DevTools protocol over the pipe: JSON messages separated by a NUL byte on file descriptors 3
  and 4, with request/response matching, events, sessions and timeouts.
- `collect.ts` creates a tab, enables Page/Runtime/Network/Profiler, disables the cache, emulates the device,
  network (Lighthouse presets with DevTools adjustment factors) and CPU, starts precise JavaScript coverage,
  installs the probe and navigates. It waits for the load event plus a quiet network window, then reads the probe
  and the coverage, and closes the browser.
- `probe.ts` runs in an isolated world before any page script. It buffers `largest-contentful-paint`,
  `layout-shift`, `longtask` and `long-animation-frame` entries, and on request describes images (natural vs.
  displayed size, `loading`, `fetchpriority`, reserved dimensions) and the DOM.
- `buildSnapshot()` aligns the monotonic DevTools clock with the page's time origin using the document's first
  byte, converts timings, maps the page's `renderBlockingStatus` onto requests, attributes long tasks to the
  scripts of overlapping long animation frames and converts coverage into unused bytes per script.
- `reduceRuns()` keeps the median run (by LCP) and every run's metrics, so `compare` knows the measurement noise.

## Design decisions

- **Zero runtime dependencies.** Smaller attack surface, nothing to audit or update at runtime, works offline.
- **Pipe instead of a debugging port.** Safer by construction and simpler than a WebSocket client.
- **Counterfactual estimates per phase.** Savings are only claimed for the phase a cause can actually shorten, and
  are capped by it — this is what turns a list of audits into an explanation.
- **Honest gaps.** Unexplained time is shown; findings without a measurable effect are observations, not guesses.
- **Stable finding ids** (host + path, not request ids) so `compare` can tell which causes were fixed.
