<p align="center"><img src="docs/assets/logo.svg" width="72" height="72" alt="Web Performance Autopsy logo"></p>

# Web Performance Autopsy

[![CI](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/ci.yml/badge.svg)](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/ci.yml)
[![CodeQL](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/codeql.yml/badge.svg)](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/codeql.yml)
[![Secret scan](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/secret-scan.yml/badge.svg)](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/secret-scan.yml)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522.18-0b8a62)
![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-6250d6)

🇪🇸 [Leer en español](README.es.md)

**Find out why a web page is slow — and the real cause, ranked by evidence.**

Many tools tell you a page is slow and hand you a list of audits. You still have to work out which of them actually
made *this* load slow, by how much and through which mechanism. Web Performance Autopsy combines the network
waterfall, bundle and coverage data, JavaScript execution, rendering, layout shifts, image sizes, third-party
scripts, API latency and Core Web Vitals into **one causal explanation**:

```text
The page takes 6.7 s to show its main content (LCP poor; target ≤ 2.5 s).

Where the time goes — LCP 6.7 s
  ███·····················  Time to first byte         698 ms  ← Slow server response (470 ms)
  ██████████··············  Resource load delay        2.8 s   ← Main image discovered late (2.3 s)
                                                                ← Slow API response: GET /api/hero (519 ms)
  ███████████·············  Resource load duration     3.2 s   ← Hero image: 2.8 MB (2.9 s)
  █·······················  Element render delay        39 ms

Probable bottleneck
  Hero image: 2.8 MB  ·  estimated saving ~2.9 s LCP  ·  confidence 80%
  The largest element on screen is the image /img/hero.png. Downloading its 2.8 MB took 3.0 s of the 6.7 s LCP;
  it is 2200×1250px but shown at 968×550px, it uses PNG… A version sized for the screen in a modern format would
  weigh about 106 KB.

Secondary bottlenecks
  • Main image discovered late (2.8 s after the first byte) — ~2.3 s LCP
  • Layout shift: images or media without dimensions (CLS +0.23)
  • Slow server response: first byte at 698 ms — ~470 ms LCP, ~470 ms FCP

Suggested investigation
  • Compare image formats: encode AVIF and WebP next to the current PNG at equal visual quality.
  • Test image dimensions: about 968px wide is enough here; serve sizes with srcset/sizes.
  • Evaluate loading priority: fetchpriority="high" and no loading="lazy" for this image.
  • Measure impact before and after changes with `perf-autopsy compare`.
```

It is **not another PageSpeed clone**: it is an engine that relates problems to their consequences and prioritizes
fixes by measured impact — and then checks its own predictions against the next measurement.

![HTML report](docs/assets/report.png)

## How it works

1. **Collect evidence** with a real Chrome or Edge (headless, throttled, over a private DevTools pipe), or import a
   **HAR** file or a **Lighthouse / PageSpeed Insights** report.
2. **Split each metric into phases** — LCP = first byte → load delay → load duration → render delay; FCP, TBT, CLS.
3. **21 analyzers** find causes and estimate a **counterfactual** for each phase they affect ("without this cause,
   this phase would be X ms shorter").
4. The **causal engine** de-duplicates overlapping claims inside each phase, links causes to causes (slow API →
   late image discovery), ranks them and reports the time no evidence explains.
5. **`compare`** measures again after a fix: verdicts against run-to-run noise, and predicted vs. measured savings.
   On the demo store the engine predicted −6.2 s of LCP; −6.0 s was measured.

Read more: [causal model](docs/CAUSAL-MODEL.md) · [architecture](docs/ARCHITECTURE.md) · [data formats](docs/DATA-FORMAT.md)

## Quick start

Requires Node.js ≥ 22.18 and, for live measurements, Chrome, Edge, Chromium or Brave.

```bash
git clone https://github.com/AleReyes77/web-performance-autopsy.git
cd web-performance-autopsy
npm ci && npm run build

npm run demo              # explain the recorded slow demo store (no browser needed)
npm run demo:es           # same, in Spanish
npm run demo:compare      # before/after the fixes, with prediction check

npm run demo:site         # start the slow demo store on http://127.0.0.1:4800/
node packages/cli/dist/main.js analyze http://127.0.0.1:4800/ --device desktop
```

## Usage

```bash
perf-autopsy analyze https://example.com                    # live run (mobile, Slow 4G, CPU 4×)
perf-autopsy analyze https://example.com --device desktop --runs 3 --save-snapshot before.json
perf-autopsy analyze page.har                               # DevTools → Network → Export HAR
perf-autopsy analyze lighthouse.json --lang es --out report.html
perf-autopsy compare before.json after.json
perf-autopsy analyze https://example.com --budget lcp=2500,cls=0.1,tbt=300   # exit 1 when over budget (CI)
perf-autopsy analyze page.har --plugin ./examples/plugins/risky-cdns.mjs
```

Formats: `text` (with an ASCII waterfall), `md`, `json`, `html` (self-contained, no JavaScript). Run
`perf-autopsy --help` for every option.

## What it can explain

| Area | Causes |
| --- | --- |
| Server & network | slow first byte, redirects, late connections to critical origins, missing compression, bandwidth contention, cache policy |
| Discovery & priority | LCP resource discovered late (script/CSS/API chains), lazy-loaded or low-priority LCP image |
| Images | heavy, oversized or legacy-format images, with the bytes a resized modern version would need |
| JavaScript | render-blocking scripts, main-thread long tasks per script, unused code (coverage), duplicated libraries |
| Rendering | render-blocking CSS, web fonts holding the main text, DOM size |
| Third parties | main-thread time, bytes and blocking requests per external site |
| APIs | slow responses on the critical path, sequential request waterfalls |
| Layout shifts | the trigger behind each shift: unsized media, font swaps, API-injected content, third-party injections |

## Packages

| Package | |
| --- | --- |
| [`@web-performance-autopsy/core`](packages/core) | Evidence model, importers, analyzers, causal engine, compare, budgets, renderers. Zero dependencies, runs in Node and browsers. |
| [`@web-performance-autopsy/collector`](packages/collector) | Live collection with Chrome/Edge over the DevTools pipe. |
| [`@web-performance-autopsy/cli`](packages/cli) | The `perf-autopsy` command. |

## Security

Analyzed pages are untrusted input. Reports escape everything and contain no scripts (strict CSP); terminal output is
stripped of control characters; the browser runs with a fresh profile, its sandbox on and no debugging port. See
[SECURITY.md](SECURITY.md).

## License

Open core under the [GNU AGPL v3 or later](LICENSE). Commercial licenses and premium plugins: see
[LICENSING.md](LICENSING.md). "Web Performance Autopsy" and its logo are trademarks of the author and are not covered
by the code license — see [TRADEMARKS.md](TRADEMARKS.md). Contributions require the [CLA](CLA.md).

Copyright © 2026 Alejandro Reyes.
