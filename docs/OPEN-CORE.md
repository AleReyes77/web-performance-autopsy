# Open core and plugins

Web Performance Autopsy splits into two layers:

| Layer | Contents | Distribution |
| --- | --- | --- |
| **Open core** (this repository) | Evidence model, importers, live collector, 21 analyzers, causal engine, compare, budgets, renderers, CLI, plugin interface | Public, AGPL-3.0-or-later |
| **Premium** | Real-user (RUM/CrUX) correlation per page template, source-map bundle composition ("which dependency is unused"), multi-page crawls, regression history and alerts, hosted team service | Private repository, commercial license |

Two mechanisms keep the valuable parts private without crippling the open version:

1. **Plugins.** Premium analyzers implement the same `AutopsyPlugin` interface as community plugins. They are
   installed privately (a private npm package or a local folder) and loaded with `--plugin` or `AUTOPSY_PLUGINS`.
2. **Server-side processing.** A hosted deployment runs the engine and the premium plugins on its own servers;
   clients only ever receive reports, never plugin code.

## Plugin interface

```ts
import type { AutopsyPlugin } from '@web-performance-autopsy/core';

const plugin: AutopsyPlugin = {
  name: 'my-plugin',
  version: '1.0.0',
  tier: 'community', // or 'premium'
  analyzers: [
    {
      id: 'my-rule',
      analyze(ctx) {
        // ctx.snapshot (evidence), ctx.derived (phases, chains, bandwidth, script time), ctx.lang, ctx.options
        return [
          {
            id: 'my-rule',
            ruleId: 'my-rule',
            category: 'network',
            title: '…',
            explanation: '…',
            evidence: [{ label: '…', value: '…' }],
            // Optional: the counterfactual. Bounded by the phase; the engine de-duplicates.
            effects: [{ metric: 'lcp', phase: 'lcp.loadDuration', estimate: 300, mechanism: '…' }],
            confidence: 0.6,
            investigation: ['…'],
          },
        ];
      },
    },
  ],
  transformReport(report, ctx) {
    return report; // enrich or reshape the final report
  },
};

export default plugin;
```

An analyzer that throws, or returns malformed findings, never breaks an analysis: the problem is recorded in
`report.warnings`. Findings without effects become observations.

## Loading plugins

```bash
perf-autopsy analyze https://example.com --plugin ./examples/plugins/risky-cdns.mjs
perf-autopsy analyze page.har --plugin @my-company/autopsy-premium
AUTOPSY_PLUGINS=./a.mjs,./b.mjs perf-autopsy analyze https://example.com
```

A plugin is code that runs with your permissions: only load plugins you trust.

## Keeping the private repository separate

- Private plugins live in their own repository; `plugins-private/` and `premium/` are git-ignored here as a safety net.
- Never copy premium code into this repository: anything pushed here is public and AGPL-licensed.
- Premium code depends on `@web-performance-autopsy/core` only through its public types and plugin interface.
