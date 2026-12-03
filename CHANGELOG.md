# Changelog

All notable changes are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/) and
the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- Open-core boundary guard (`npm run scan:open-core`, also part of `npm run check` and CI): fails if private or
  premium code (`premium/`, `plugins-private/`, or a `tier: 'premium'` plugin copied into the open core) is tracked
  in this public repository. Turns the `.gitignore` convention into an enforced invariant.

## [0.1.0] - 2026-11-30

### Added

- `@web-performance-autopsy/core`: causal engine — metric phases (LCP sub-parts, FCP, TBT, CLS), counterfactual
  savings de-duplicated inside each phase, cause → cause links, ranking into a probable bottleneck and secondary
  bottlenecks, honest "not explained by the evidence" remainder.
- 21 built-in analyzers: slow server, redirects, late connections, render-blocking JS/CSS, web fonts, heavy and
  oversized images, lazy or unprioritized LCP image, late discovery of the LCP resource, bandwidth contention,
  main-thread blocking, unused and duplicated JavaScript, third parties, slow and sequential APIs, layout-shift
  root causes, missing compression, cache policy, DOM size.
- Importers for DevTools HAR files and Lighthouse / PageSpeed Insights JSON (including CrUX field data).
- `@web-performance-autopsy/collector`: live collection with Chrome or Edge over the DevTools pipe (no port),
  network/CPU throttling presets, JavaScript coverage, long-animation-frame script attribution, median of runs.
- Reports in text (with ASCII waterfall), Markdown, JSON and self-contained HTML (SVG waterfall, causal chain),
  in English and Spanish.
- `perf-autopsy analyze | collect | compare | rules`, performance budgets for CI, plugin loading.
- `compare`: before/after verdicts against measurement noise and a check of predicted vs measured savings.
- Demo store with planted problems and its fixed version; recorded snapshot, HAR and Lighthouse fixtures.
- AGPL-3.0 open core, CLA, trademark policy, security policy, CodeQL, TruffleHog, Dependabot, signed commits.
