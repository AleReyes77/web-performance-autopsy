# The causal model

Most tools list problems. The autopsy answers a different question: **which of these problems made this page slow,
by how much, and through which mechanism?** This document explains how.

## 1. Metrics are decomposed into phases

A metric is the end of a chain of waits. Each wait is a phase, and the phases add up to the metric.

| Metric | Phases |
| --- | --- |
| **LCP** (image) | Time to first byte → **resource load delay** (first byte → image requested) → **resource load duration** (requested → last byte) → **element render delay** (last byte → painted) |
| **LCP** (text) | Time to first byte → render delay |
| **FCP** | Time to first byte → first byte to first paint |
| **TBT** | Main-thread blocking (sum of the part beyond 50 ms of every long task after FCP) |
| **CLS** | Layout shifts of the largest session window (gap < 1 s, window ≤ 5 s) |
| **Load** (HAR only) | Network until the load event |

The LCP sub-parts follow the method published by the Chrome team (web.dev, "Optimize LCP").

## 2. Causes claim phases with a counterfactual

Every finding carries effects: *"if this cause were removed, this phase would be this much shorter"*. The estimate
is specific to the mechanism:

| Cause | Phase | Estimate |
| --- | --- | --- |
| Slow server | TTFB | server wait − 200 ms (a cached or well-tuned response) |
| Redirects | TTFB | time spent in redirect hops |
| Late discovery of the LCP resource | load delay | load delay − 100 ms (what the preload scanner would need) |
| Lazy-loaded LCP image | load delay | load delay − 100 ms |
| Slow API in the discovery chain | load delay | API duration |
| Heavy / oversized LCP image | load duration | avoidable bytes ÷ observed speed of that download |
| Bandwidth contention | load duration | share of competing bytes × duration × 0.7 |
| Render-blocking JS / CSS | FCP, LCP render delay | **gate counterfactual**: the phase ends when the last blocking file arrives; recompute that moment without (or with smaller) files |
| Unused JavaScript, missing compression | FCP, LCP render delay | gate counterfactual with the smaller transfer |
| Long tasks (first or third party) | TBT, FCP, LCP render delay | blocking time; task time overlapping each phase |
| Layout shift causes | CLS | score of the shifts with that cause |

**Avoidable image bytes.** The size that would be enough is estimated from the displayed size × device pixel ratio
(capped at 2×, beyond which extra pixels are hardly visible), a conservative modern-format factor (JPEG 0.7,
PNG 0.5, GIF 0.35, WebP 0.85) and a quality budget of 0.2 bytes per pixel. When Lighthouse already computed the
waste, its numbers are used (several audits combined multiplicatively).

**Layout shifts look backwards.** The element that moved is the victim, not the cause. The engine looks at what
happened just before each shift: an image without dimensions whose size became known (≤ 300 ms after its first
bytes or ≤ 250 ms after it finished), a web font (≤ 150 ms), an API response (≤ 600 ms), a third-party script
(≤ 600 ms), or a hint from another tool. Otherwise the cause is reported as not identified.

**Hidden dependencies.** Requests created by script right after an API response (≤ 150 ms) are treated as revealed
by that response, so a chain like `HTML → app.js → /api/hero → hero.jpg` is recovered even when the browser reports
no initiator.

## 3. Claims are de-duplicated inside each phase

Two causes can explain the same milliseconds (e.g. "blocking JavaScript" and "unused JavaScript" both shorten the
time the first paint waits for `vendor.js`). For each phase:

```
capacity = phase duration   (TBT: the TBT value; CLS: the CLS value)
claims   = Σ estimates of every finding on this phase
if claims > capacity: every claim × capacity / claims
unexplained = capacity − Σ allocated
```

A phase is therefore never explained more than once, and what no evidence explains is shown as such.

## 4. Scoring and ranking

```
score = 100 × confidence × Σ_metric  weight(metric) × severity(metric) × min(1.5, saving / scale(metric))
```

| Metric | Weight | Scale |
| --- | --- | --- |
| LCP | 0.35 | 1000 ms |
| TBT | 0.25 | 300 ms |
| CLS | 0.20 | 0.1 |
| FCP | 0.15 | 1000 ms |
| TTFB | 0.05 | 600 ms |
| Load | 0.10 (0.03 when LCP exists) | 2000 ms |

Severity is 0.5 for a metric already rated *good*, 1 for *needs improvement* and 1.5 for *poor*. The highest score is
the **probable bottleneck**; up to three more with at least 10 % of its score are **secondary bottlenecks**. Findings
with no measurable effect become **observations** (e.g. cache policy, which only matters on repeat visits).

The **primary metric** of the headline is the measured one furthest beyond its "good" threshold (LCP wins ties).

## 5. The causal graph

```
metric ◀── phase ◀── cause ◀── cause
 LCP      load delay   late discovery   slow /api/hero
```

Edges from causes to phases carry the de-duplicated milliseconds and the mechanism sentence. Cause → cause edges
link a finding to another one whose chain contains its requests (slow API → late discovery; third-party script →
injected-content layout shift).

## 6. Closing the loop: prediction vs measurement

`perf-autopsy compare before after` marks every metric as improved, regressed or **within noise** (run-to-run spread
when several runs were taken; otherwise 8 % / 100 ms for paint metrics, 20 % / 50 ms for TBT, 0.02 for CLS). For the
causes that disappeared it adds up their predicted savings and compares them with the measured change. On the demo
store the engine predicted −6.2 s of LCP and −6.0 s was measured.

## Limits

- Lab data describes one load on one device and network. Use several runs and real-user data to generalize.
- Without main-thread data (HAR) JavaScript execution cannot be explained; without paint metrics (HAR) the load event
  stands in for the user's experience. The report says so.
- Lighthouse with simulated throttling has two clocks; the autopsy uses the observed timeline so requests and
  metrics agree, and warns that absolute values differ from the Lighthouse score.
- Estimates are evidence-based but not guarantees. Each finding lists the experiment that confirms it.
