// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.
/**
 * Example community plugin: flags scripts served from CDNs that were compromised or shut down.
 * A page that loads them is slow (a dead host stalls the load) and unsafe (a hijacked host can
 * inject code). Load it with:
 *
 *   perf-autopsy analyze page.har --plugin ./examples/plugins/risky-cdns.mjs
 *
 * @type {import('@web-performance-autopsy/core').AutopsyPlugin}
 */
const RISKY = {
  'polyfill.io': 'taken over in 2024 and used to inject malware',
  'cdn.polyfill.io': 'taken over in 2024 and used to inject malware',
  'bootcss.com': 'same operator as the compromised polyfill.io',
  'bootcdn.net': 'same operator as the compromised polyfill.io',
  'staticfile.org': 'same operator as the compromised polyfill.io',
  'rawgit.com': 'shut down; files may disappear or change',
};

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export default {
  name: 'risky-cdns',
  version: '1.0.0',
  tier: 'community',
  analyzers: [
    {
      id: 'risky-cdn',
      analyze(ctx) {
        const es = ctx.lang === 'es';
        const findings = [];
        for (const r of ctx.snapshot.resources) {
          const host = hostOf(r.url);
          const match = Object.keys(RISKY).find((d) => host === d || host.endsWith(`.${d}`));
          if (!match || r.type !== 'script') continue;
          findings.push({
            id: `risky-cdn:${host}`,
            ruleId: 'risky-cdn',
            category: 'third-party',
            title: es ? `Script desde un CDN de riesgo: ${host}` : `Script from a risky CDN: ${host}`,
            explanation: es
              ? `${r.url} se carga desde ${host}, ${RISKY[match]}. Cópialo a tu propio servidor o elimínalo.`
              : `${r.url} is loaded from ${host}, ${RISKY[match]}. Self-host it or remove it.`,
            evidence: [{ label: 'URL', value: r.url, resourceId: r.id }],
            effects: [],
            confidence: 0.95,
            investigation: [
              es ? 'Busca en el código y en el gestor de etiquetas dónde se incluye.' : 'Search the code and the tag manager for where it is included.',
              es ? 'Sirve una copia revisada desde tu dominio, con Subresource Integrity.' : 'Serve a reviewed copy from your own domain, with Subresource Integrity.',
            ],
            resources: [r.id],
          });
        }
        return findings;
      },
    },
  ],
};
