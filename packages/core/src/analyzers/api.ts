// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** API causes: slow fetch/XHR responses and sequential request waterfalls on the critical path. */
import { tr } from '../i18n.js';
import type { Analyzer, AnalyzerContext, Effect, Finding, Resource } from '../types.js';
import { isApiRequest, overlap, sum } from '../util.js';
import { effect, effects, keyOf, ms, name, phase } from './helpers.js';

const SLOW_API_MS = 500;

/** Effects of an API request (or a chain ending in `last`) on the LCP phases. */
function lcpEffects(ctx: AnalyzerContext, first: Resource, last: Resource, estimate: number, mechanism: string): Effect[] {
  const lcp = ctx.derived.lcp;
  const lcpRes = ctx.derived.lcpResource;
  if (lcp === undefined || last.endTime > lcp) return [];
  // 1. The LCP resource was requested through a chain that contains the API call.
  if (lcpRes && ctx.derived.chainOf(lcpRes).some((r) => r.id === last.id)) {
    return effects(effect(ctx, 'lcp.loadDelay', estimate, mechanism));
  }
  // 2. The main content appeared right after the response (client-side rendering of API data).
  const render = phase(ctx, 'lcp.renderDelay');
  if (render && lcp - last.endTime <= 500) {
    const inside = overlap(first.startTime, last.endTime, render.start, render.end);
    return effects(effect(ctx, 'lcp.renderDelay', Math.min(estimate, inside), mechanism));
  }
  return [];
}

export const slowApi: Analyzer = {
  id: 'slow-api',
  analyze(ctx) {
    const { lang } = ctx;
    const findings: Finding[] = [];
    for (const r of ctx.snapshot.resources) {
      if (!isApiRequest(r) || r.failed) continue;
      const duration = r.endTime - r.startTime;
      const wait = r.timing?.wait;
      if (duration < SLOW_API_MS && (wait ?? 0) < 400) continue;
      const mechanism = tr(
        lang,
        'The page needs this response before it can show what depends on it.',
        'La página necesita esta respuesta antes de mostrar lo que depende de ella.',
      );
      const found = lcpEffects(ctx, r, r, duration, mechanism);
      const onPath = found.length > 0;
      const label = `${r.method ?? 'GET'} ${name(ctx, r, 50)}`;
      findings.push({
        id: `slow-api:${r.method ?? 'GET'} ${keyOf(r)}`,
        ruleId: 'slow-api',
        category: 'api',
        title: tr(lang, `Slow API response: ${label} (${ms(ctx, duration)})`, `Respuesta lenta de API: ${label} (${ms(ctx, duration)})`),
        explanation: onPath
          ? tr(
              lang,
              `${label} took ${ms(ctx, duration)}${wait !== undefined ? ` (${ms(ctx, wait)} of server time)` : ''} and the main content waited for it.`,
              `${label} tardó ${ms(ctx, duration)}${wait !== undefined ? ` (${ms(ctx, wait)} de tiempo de servidor)` : ''} y el contenido principal la esperó.`,
            )
          : tr(
              lang,
              `${label} took ${ms(ctx, duration)}${wait !== undefined ? ` (${ms(ctx, wait)} of server time)` : ''}. It did not delay the main content of this load, but whatever depends on it appears late.`,
              `${label} tardó ${ms(ctx, duration)}${wait !== undefined ? ` (${ms(ctx, wait)} de tiempo de servidor)` : ''}. No retrasó el contenido principal de esta carga, pero lo que depende de ella aparece tarde.`,
            ),
        evidence: [
          { label: tr(lang, 'Duration', 'Duración'), value: ms(ctx, duration), resourceId: r.id },
          ...(wait !== undefined ? [{ label: tr(lang, 'Server wait', 'Espera del servidor'), value: ms(ctx, wait) }] : []),
          { label: tr(lang, 'Requested at', 'Pedida a los'), value: ms(ctx, r.startTime) },
          ...(r.initiator?.url ? [{ label: tr(lang, 'Started by', 'Iniciada por'), value: name(ctx, { ...r, url: r.initiator.url }, 50) }] : []),
        ],
        effects: found,
        confidence: onPath ? 0.6 : 0.7,
        investigation: [
          tr(lang, 'Trace the endpoint on the server (Server-Timing header or APM) to see where the time goes.', 'Traza el endpoint en el servidor (encabezado Server-Timing o APM) para ver en qué se va el tiempo.'),
          tr(lang, 'Cache the response, or render the data on the server with the HTML.', 'Guarda la respuesta en caché, o renderiza los datos en el servidor junto con el HTML.'),
          tr(lang, 'Start the request earlier (in the HTML, or with <link rel="preload" as="fetch">).', 'Inicia la petición antes (en el HTML, o con <link rel="preload" as="fetch">).'),
        ],
        resources: [r.id],
      });
    }
    return findings;
  },
};

export const sequentialApi: Analyzer = {
  id: 'sequential-api',
  analyze(ctx) {
    const { lang } = ctx;
    const apis = ctx.snapshot.resources.filter((r) => isApiRequest(r) && !r.failed).sort((a, b) => a.startTime - b.startTime);
    if (apis.length < 2) return [];
    // Longest chain where each request starts right after the previous one ends (it waited for it).
    const best = new Map<string, Resource[]>();
    for (const b of apis) {
      let chain: Resource[] = [b];
      for (const a of apis) {
        if (a === b) break;
        const gap = b.startTime - a.endTime;
        if (gap < -5 || gap > 100) continue;
        const prev = best.get(a.id) ?? [a];
        if (prev.length + 1 > chain.length) chain = [...prev, b];
      }
      best.set(b.id, chain);
    }
    const chain = [...best.values()].sort((x, y) => y.length - x.length || totalSpan(y) - totalSpan(x))[0];
    if (!chain || chain.length < 2) return [];
    const durations = chain.map((r) => r.endTime - r.startTime);
    const saving = sum(durations) - Math.max(...durations);
    if (saving < 150) return [];
    const mechanism = tr(
      lang,
      'Each request waits for the previous one; in parallel they would cost only the slowest.',
      'Cada petición espera a la anterior; en paralelo solo costarían lo que la más lenta.',
    );
    const first = chain[0]!;
    const last = chain[chain.length - 1]!;
    return [
      {
        id: 'sequential-api',
        ruleId: 'sequential-api',
        category: 'api',
        title: tr(lang, `${chain.length} API requests in sequence (${ms(ctx, last.endTime - first.startTime)})`, `${chain.length} peticiones de API en secuencia (${ms(ctx, last.endTime - first.startTime)})`),
        explanation: tr(
          lang,
          `These requests ran one after another: each started when the previous one finished. Run in parallel, the same data would arrive about ${ms(ctx, saving)} earlier.`,
          `Estas peticiones corrieron una tras otra: cada una empezó cuando terminó la anterior. En paralelo, los mismos datos llegarían unos ${ms(ctx, saving)} antes.`,
        ),
        evidence: chain.map((r, i) => ({ label: `${i + 1}.`, value: `${r.method ?? 'GET'} ${name(ctx, r, 50)} — ${ms(ctx, r.startTime)} → ${ms(ctx, r.endTime)}`, resourceId: r.id })),
        effects: lcpEffects(ctx, first, last, saving, mechanism),
        confidence: 0.45,
        investigation: [
          tr(lang, 'Check whether the requests really depend on each other; start independent ones together (Promise.all).', 'Comprueba si las peticiones realmente dependen entre sí; inicia juntas las independientes (Promise.all).'),
          tr(lang, 'Or add one endpoint that returns everything the screen needs.', 'O crea un endpoint que devuelva todo lo que la pantalla necesita.'),
        ],
        resources: chain.map((r) => r.id),
      },
    ];
  },
};

function totalSpan(chain: Resource[]): number {
  return chain.length ? chain[chain.length - 1]!.endTime - chain[0]!.startTime : 0;
}
