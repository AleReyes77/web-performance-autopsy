// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Server and connection causes: slow first byte, redirects, connection setup to critical origins. */
import { tr } from '../i18n.js';
import type { Analyzer, Finding, Resource } from '../types.js';
import { parseUrl } from '../util.js';
import { bytes, effect, effects, ms, name, phase } from './helpers.js';

const TARGET_SERVER_WAIT = 200;

export const slowServerResponse: Analyzer = {
  id: 'slow-server-response',
  analyze(ctx) {
    const { lang } = ctx;
    const doc = ctx.derived.document;
    const ttfb = ctx.derived.ttfb;
    if (!doc || ttfb === undefined) return [];
    const t = doc.timing ?? {};
    const setup = (t.dns ?? 0) + (t.connect ?? 0) + (t.tls ?? 0);
    const wait = t.wait ?? Math.max(0, (doc.responseStart ?? ttfb) - doc.startTime - setup - (t.queueing ?? 0));
    if (!(ttfb > 800 || wait > 600)) return [];
    const saving = Math.max(0, wait - TARGET_SERVER_WAIT);
    const mechanism = tr(
      lang,
      'Nothing can be painted before the HTML arrives; every millisecond of server time delays every metric.',
      'No se puede pintar nada antes de que llegue el HTML; cada milisegundo del servidor retrasa todas las métricas.',
    );
    const found: Finding = {
      id: 'slow-server-response',
      ruleId: 'slow-server-response',
      category: 'server',
      title: tr(lang, `Slow server response: first byte at ${ms(ctx, ttfb)}`, `Servidor lento: primer byte a los ${ms(ctx, ttfb)}`),
      explanation: tr(
        lang,
        `The server took ${ms(ctx, wait)} to start answering the HTML request. The whole page waits for it: the first byte arrived at ${ms(ctx, ttfb)}, so no content could appear earlier.`,
        `El servidor tardó ${ms(ctx, wait)} en empezar a responder el HTML. Toda la página lo espera: el primer byte llegó a los ${ms(ctx, ttfb)}, así que ningún contenido pudo aparecer antes.`,
      ),
      evidence: [
        { label: 'TTFB', value: ms(ctx, ttfb), resourceId: doc.id },
        { label: tr(lang, 'Server wait', 'Espera del servidor'), value: ms(ctx, wait) },
        ...(setup > 0 ? [{ label: tr(lang, 'DNS + connection + TLS', 'DNS + conexión + TLS'), value: ms(ctx, setup) }] : []),
        ...(doc.protocol ? [{ label: tr(lang, 'Protocol', 'Protocolo'), value: doc.protocol }] : []),
      ],
      effects: effects(
        effect(ctx, 'lcp.ttfb', saving, mechanism),
        effect(ctx, 'fcp.ttfb', saving, mechanism),
        effect(ctx, 'load.network', saving, mechanism),
      ),
      confidence: doc.timing?.wait !== undefined ? 0.85 : 0.65,
      investigation: [
        tr(lang, 'Add a Server-Timing header to split the time into database, application and template rendering.', 'Agrega un encabezado Server-Timing para separar el tiempo en base de datos, aplicación y renderizado de plantillas.'),
        tr(lang, 'Test a cached response (CDN or full-page cache) and compare the TTFB.', 'Prueba una respuesta en caché (CDN o caché de página completa) y compara el TTFB.'),
        tr(lang, 'Measure TTFB from the region of your users: distance to the origin adds latency.', 'Mide el TTFB desde la región de tus usuarios: la distancia al servidor agrega latencia.'),
        tr(lang, 'Measure again after the change with `perf-autopsy compare` to confirm the saving.', 'Vuelve a medir después del cambio con `perf-autopsy compare` para confirmar el ahorro.'),
      ],
      resources: [doc.id],
    };
    return found.effects.length ? [found] : [];
  },
};

export const redirects: Analyzer = {
  id: 'redirects',
  analyze(ctx) {
    const { lang } = ctx;
    const doc = ctx.derived.document;
    if (!doc) return [];
    const hops = ctx.snapshot.resources.filter(
      (r) => r.type === 'document' && r.status !== undefined && r.status >= 300 && r.status < 400 && r.startTime <= doc.startTime,
    );
    if (!hops.length) return [];
    const first = Math.min(...hops.map((r) => r.startTime));
    const cost = Math.max(0, doc.startTime - first, ...hops.map((r) => r.endTime - r.startTime));
    if (cost < 30) return [];
    const mechanism = tr(lang, 'Each redirect is a full round trip before the real HTML is requested.', 'Cada redirección es un viaje completo antes de pedir el HTML real.');
    return [
      {
        id: 'redirects',
        ruleId: 'redirects',
        category: 'server',
        title: tr(lang, `${hops.length} redirect(s) before the page: ${ms(ctx, cost)}`, `${hops.length} redirección(es) antes de la página: ${ms(ctx, cost)}`),
        explanation: tr(
          lang,
          `The browser was sent through ${hops.length} redirect(s) before reaching ${name(ctx, doc)}. That time is added to the first byte of the page.`,
          `El navegador pasó por ${hops.length} redirección(es) antes de llegar a ${name(ctx, doc)}. Ese tiempo se suma al primer byte de la página.`,
        ),
        evidence: hops.map((r) => ({ label: `${r.status}`, value: `${name(ctx, r)} (${ms(ctx, r.endTime - r.startTime)})`, resourceId: r.id })),
        effects: effects(effect(ctx, 'lcp.ttfb', cost, mechanism), effect(ctx, 'fcp.ttfb', cost, mechanism), effect(ctx, 'load.network', cost, mechanism)),
        confidence: 0.9,
        investigation: [
          tr(lang, 'Link directly to the final URL (protocol, www, trailing slash).', 'Enlaza directamente a la URL final (protocolo, www, barra final).'),
          tr(lang, 'Check ad and campaign links: they often add extra hops.', 'Revisa los enlaces de anuncios y campañas: suelen agregar saltos extra.'),
        ],
        resources: hops.map((r) => r.id),
      },
    ];
  },
};

/** Connection setup (DNS + TCP + TLS) to another origin on the critical path: a preconnect would hide it. */
export const connectionSetup: Analyzer = {
  id: 'connection-setup',
  analyze(ctx) {
    const { lang } = ctx;
    const doc = ctx.derived.document;
    const docOrigin = doc ? parseUrl(doc.url)?.origin : undefined;
    const critical: { resource: Resource; phase: 'lcp.loadDuration' | 'fcp.renderBlocking' }[] = [];
    const lcpRes = ctx.derived.lcpResource;
    if (lcpRes) critical.push({ resource: lcpRes, phase: 'lcp.loadDuration' });
    for (const r of ctx.derived.renderBlocking) critical.push({ resource: r, phase: 'fcp.renderBlocking' });

    const byOrigin = new Map<string, Finding>();
    for (const { resource, phase: phaseId } of critical) {
      const origin = parseUrl(resource.url)?.origin;
      if (!origin || origin === docOrigin) continue;
      const t = resource.timing ?? {};
      const setup = (t.dns ?? 0) + (t.connect ?? 0) + (t.tls ?? 0);
      if (setup < 100 || !phase(ctx, phaseId)) continue;
      const mechanism = tr(
        lang,
        'The connection to this origin was opened only when the resource was requested; a preconnect would open it while the HTML downloads.',
        'La conexión a este origen se abrió recién al pedir el recurso; un preconnect la abriría mientras se descarga el HTML.',
      );
      const existing = byOrigin.get(origin);
      const e = effect(ctx, phaseId, setup, mechanism);
      if (existing) {
        if (e && !existing.effects.some((x) => x.phase === e.phase)) existing.effects.push(e);
        existing.evidence.push({ label: tr(lang, 'Resource', 'Recurso'), value: name(ctx, resource), resourceId: resource.id });
        continue;
      }
      byOrigin.set(origin, {
        id: `connection-setup:${origin}`,
        ruleId: 'connection-setup',
        category: 'network',
        title: tr(lang, `Late connection to ${new URL(origin).host}: ${ms(ctx, setup)}`, `Conexión tardía a ${new URL(origin).host}: ${ms(ctx, setup)}`),
        explanation: tr(
          lang,
          `A critical resource lives on ${new URL(origin).host}. The browser spent ${ms(ctx, setup)} on DNS, TCP and TLS before it could even ask for it.`,
          `Un recurso crítico está en ${new URL(origin).host}. El navegador gastó ${ms(ctx, setup)} en DNS, TCP y TLS antes de poder pedirlo.`,
        ),
        evidence: [
          { label: 'DNS', value: ms(ctx, t.dns ?? 0) },
          { label: tr(lang, 'Connection', 'Conexión'), value: ms(ctx, t.connect ?? 0) },
          { label: 'TLS', value: ms(ctx, t.tls ?? 0) },
          { label: tr(lang, 'Resource', 'Recurso'), value: `${name(ctx, resource)} (${bytes(ctx, resource.transferSize ?? 0)})`, resourceId: resource.id },
        ],
        effects: effects(e),
        confidence: 0.6,
        investigation: [
          tr(lang, `Add <link rel="preconnect" href="${origin}"> in the <head>.`, `Agrega <link rel="preconnect" href="${origin}"> en el <head>.`),
          tr(lang, 'Or serve the resource from your own origin to reuse the existing connection.', 'O sirve el recurso desde tu propio origen para reutilizar la conexión existente.'),
        ],
        resources: [resource.id],
      });
    }
    return [...byOrigin.values()].filter((f) => f.effects.length);
  },
};
