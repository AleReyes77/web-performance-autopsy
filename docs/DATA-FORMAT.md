# Data formats

## Inputs

| Input | Detected by | What it contains | What the autopsy can explain |
| --- | --- | --- | --- |
| Live URL | `http(s)://` | Everything below, measured in Chrome/Edge | Network, rendering, JavaScript, layout shifts, Core Web Vitals |
| Autopsy snapshot (`*.snapshot.json`) | `schemaVersion: 1` + `resources` | A previous collection (`--save-snapshot` or `collect`) | Same as the live run, reproducibly |
| HAR 1.2 (`*.har`) | `log.entries` | Requests, timings, sizes; Chromium adds priority and initiator | Network only: server, redirects, blocking resources (heuristic), images by weight, compression, APIs, load event |
| Lighthouse JSON / PageSpeed Insights API | `lighthouseVersion` + `audits`, or `lighthouseResult` | Lab metrics, requests, LCP element and phases, long tasks, layout shifts, image/JS audits, CrUX field data (PSI) | Most causes; observed timeline |

## PageSnapshot (schema version 1)

All times are **milliseconds from navigation start**, all sizes **bytes**.

```jsonc
{
  "schemaVersion": 1,
  "url": "https://shop.example.com/",          // requested URL
  "finalUrl": "https://shop.example.com/",     // after redirects
  "collectedAt": "2026-11-30T20:48:00.000Z",
  "source": "browser",                          // browser | har | lighthouse
  "environment": {
    "device": "mobile",
    "viewport": { "width": 412, "height": 823, "deviceScaleFactor": 1.75 },
    "network": { "name": "Slow 4G", "latencyMs": 562.5, "downloadKbps": 1474.6, "uploadKbps": 675 },
    "cpuSlowdown": 4,
    "userAgent": "…", "browser": "Edg/…", "notes": ["…"]
  },
  "metrics": { "ttfb": 730, "fcp": 2976, "lcp": 6692, "cls": 0.39, "tbt": 0, "domContentLoaded": 2926, "load": 2929 },
  "metricSamples": { "lcp": [6608, 6756, 6588] },   // one value per run (optional)
  "runs": 3,
  "fieldMetrics": [{ "id": "lcp", "p75": 3100, "category": "AVERAGE" }],   // CrUX (optional)
  "lcpElement": { "kind": "image", "tag": "IMG", "selector": "div#hero > img", "url": "…/hero.png", "resourceId": "26944.17" },
  "resources": [
    {
      "id": "26944.17", "url": "https://shop.example.com/img/hero.png", "method": "GET",
      "type": "image",                         // document script stylesheet image font fetch xhr media other
      "mimeType": "image/png", "status": 200, "protocol": "h2",
      "priority": "Low",                       // initial priority: VeryHigh High Medium Low VeryLow
      "initiator": { "type": "script", "url": "…/app.js" },   // parser script preload stylesheet redirect other
      "startTime": 3556, "responseStart": 3710, "endTime": 6633,
      "timing": { "queueing": 2, "dns": 0, "connect": 0, "tls": 0, "wait": 150, "download": 2923 },
      "transferSize": 2792666, "resourceSize": 2792390,
      "contentEncoding": "gzip", "cacheControl": "no-cache", "fromCache": false,
      "renderBlocking": "no",                  // yes | probable (heuristic) | no
      "unusedBytes": 0,                        // scripts: bytes never executed during the load
      "thirdParty": false                      // set by the engine
    }
  ],
  "longTasks": [{ "start": 2432, "duration": 441, "attribution": [{ "url": "…/app.js", "duration": 260 }] }],
  "layoutShifts": [{ "time": 3734, "value": 0.233, "hadRecentInput": false,
                     "sources": [{ "selector": "main > h1", "tag": "H1", "previousRect": {…}, "currentRect": {…} }],
                     "causeHints": ["Media element lacking an explicit size"] }],
  "images": [{ "url": "…/hero.png", "selector": "div#hero > img", "naturalWidth": 2200, "naturalHeight": 1250,
               "displayWidth": 968, "displayHeight": 550, "loading": "lazy", "fetchPriority": "high",
               "hasDimensions": false, "inViewport": true, "wastedBytesHint": 0 }],
  "dom": { "nodes": 812, "depth": 14 },
  "hasMainThreadData": true,
  "warnings": ["…"]
}
```

Limits applied on input: 5 000 requests, 5 000 long tasks, 2 000 layout shifts, 2 000 images, URLs ≤ 4 096
characters, other strings ≤ 500, input files ≤ 512 MB.

## AutopsyReport

`perf-autopsy analyze … --format json` returns:

| Field | Meaning |
| --- | --- |
| `page` | URL, evidence source, test conditions, runs |
| `metrics` | `{ id, value, rating, spread }` for each measured metric |
| `fieldMetrics` | real-user p75 values when the input had them |
| `primaryMetric`, `headline` | the metric the report leads with, and the one-sentence verdict |
| `bottleneck` | the top `RankedFinding` |
| `secondary`, `others` | the rest of the ranked findings |
| `observations` | findings without a measurable effect on the main metrics |
| `breakdowns` | per metric: phases, the findings that explain each phase (de-duplicated ms), unexplained time, explained fraction |
| `causalGraph` | nodes (metric, phase, cause) and weighted edges with mechanisms |
| `context` | requests and bytes per type, JavaScript summary, third parties, waterfall rows, top layout shifts |
| `warnings`, `plugins` | limits of the evidence; plugins that ran |

A `RankedFinding` is a `Finding` (`id`, `ruleId`, `category`, `title`, `explanation`, `evidence[]`, `effects[]`,
`confidence`, `investigation[]`, `resources[]`, `leadsTo[]`) plus `rank`, `score` and de-duplicated `savings` per
metric.

## Comparison

`perf-autopsy compare … --format json` returns `metrics[]` (before, after, delta, noise, verdict), `resolved[]`,
`persisting[]`, `introduced[]`, `predictions[]` (predicted vs measured saving and their ratio) and a `summary`.
