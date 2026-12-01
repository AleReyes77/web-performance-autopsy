// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Network causes: late discovery of the LCP resource, bandwidth contention, missing compression, cache policy. */
import { tr } from '../i18n.js';
import type { Analyzer, Finding, Resource } from '../types.js';
import { bytesOf, isApiRequest, isTextResource } from '../util.js';
import { beforeLoad, bytes, effect, effects, gateSaving, ms, name, phase } from './helpers.js';
import { imageWaste } from './images.js';

/** Time the preload scanner needs to see a resource that is written in the HTML. */
const DISCOVERY_ALLOWANCE = 100;

export const lcpLateDiscovery: Analyzer = {
  id: 'lcp-late-discovery',
  analyze(ctx) {
    const { lang } = ctx;
    const res = ctx.derived.lcpResource;
    const delay = phase(ctx, 'lcp.loadDelay');
    if (!res || !delay || !res.initiator) return [];
    const chain = ctx.derived.chainOf(res);
    const viaParser = res.initiator.type === 'parser' || res.initiator.type === 'preload';
    if (viaParser && chain.length <= 2) return [];
    const duration = delay.end - delay.start;
    if (duration < DISCOVERY_ALLOWANCE + 50) return [];
    const middle = chain.slice(1, -1);
    const api = middle.filter(isApiRequest);
    const chainText = chain.map((r) => `${name(ctx, r, 30)} (${ms(ctx, r.endTime)})`).join(' → ');
    const by =
      res.initiator.type === 'stylesheet'
        ? tr(lang, 'a stylesheet (CSS background)', 'una hoja de estilos (fondo CSS)')
        : tr(lang, 'JavaScript', 'JavaScript');
    const mechanism = tr(
      lang,
      'The resource is not in the initial HTML, so it can only be requested after the chain that reveals it finishes.',
      'El recurso no está en el HTML inicial, así que solo se puede pedir cuando termina la cadena que lo revela.',
    );
    const finding: Finding = {
      id: 'lcp-late-discovery',
      ruleId: 'lcp-late-discovery',
      category: 'network',
      title: tr(lang, `Main image discovered late (${ms(ctx, duration)} after the first byte)`, `Imagen principal descubierta tarde (${ms(ctx, duration)} después del primer byte)`),
      explanation: tr(
        lang,
        `The LCP resource ${name(ctx, res)} is requested by ${by}, not by the HTML. The browser could only ask for it at ${ms(ctx, res.startTime)}, after: ${chainText}.${api.length ? ' Its URL depends on an API response.' : ''}`,
        `El recurso del LCP ${name(ctx, res)} lo pide ${by}, no el HTML. El navegador solo pudo pedirlo a los ${ms(ctx, res.startTime)}, después de: ${chainText}.${api.length ? ' Su URL depende de la respuesta de una API.' : ''}`,
      ),
      evidence: chain.map((r, i) => ({
        label: i === 0 ? tr(lang, 'Start', 'Inicio') : `${i}.`,
        value: `${name(ctx, r, 50)} — ${ms(ctx, r.startTime)} → ${ms(ctx, r.endTime)}`,
        resourceId: r.id,
      })),
      effects: effects(effect(ctx, 'lcp.loadDelay', duration - DISCOVERY_ALLOWANCE, mechanism)),
      confidence: chain.length > 1 ? 0.75 : 0.55,
      investigation: [
        api.length
          ? tr(lang, 'Render the image URL in the server HTML instead of fetching it from the API on the client.', 'Escribe la URL de la imagen en el HTML del servidor en lugar de pedirla a la API desde el cliente.')
          : tr(lang, 'Put the image in the HTML as <img> (or preload it with <link rel="preload" as="image">).', 'Pon la imagen en el HTML como <img> (o precárgala con <link rel="preload" as="image">).'),
        tr(lang, 'Check the request start of the image in the waterfall before and after the change.', 'Revisa en la cascada el inicio de la petición de la imagen antes y después del cambio.'),
      ],
      resources: chain.map((r) => r.id),
    };
    return finding.effects.length ? [finding] : [];
  },
};

export const bandwidthContention: Analyzer = {
  id: 'bandwidth-contention',
  analyze(ctx) {
    const { lang } = ctx;
    const res = ctx.derived.lcpResource;
    const span = phase(ctx, 'lcp.loadDuration');
    if (!res || !span) return [];
    const duration = span.end - span.start;
    if (duration < 200) return [];
    const { bytes: competing, top } = ctx.derived.bytesDuring(span.start, span.end, new Set([res.id]));
    const own = bytesOf(res);
    if (competing < 50_000 || own <= 0) return [];
    const share = competing / (competing + own);
    const saving = Math.min(duration * share, ctx.derived.msForBytes(competing)) * 0.7;
    if (saving < 100) return [];
    const mechanism = tr(
      lang,
      'Bandwidth is shared: every byte downloaded at the same time slows the main image down.',
      'El ancho de banda se comparte: cada byte descargado al mismo tiempo frena la imagen principal.',
    );
    const offenders = top.slice(0, 6);
    const lazyCandidates = offenders.filter((o) => o.resource.type === 'image' && !imageWaste(ctx, o.resource)?.info?.inViewport);
    const finding: Finding = {
      id: 'bandwidth-contention',
      ruleId: 'bandwidth-contention',
      category: 'network',
      title: tr(
        lang,
        `Main image competes for bandwidth with ${top.length} request(s) (${bytes(ctx, competing)})`,
        `La imagen principal compite por ancho de banda con ${top.length} petición(es) (${bytes(ctx, competing)})`,
      ),
      explanation: tr(
        lang,
        `While ${name(ctx, res)} downloaded (${ms(ctx, duration)}), the page also downloaded ${bytes(ctx, competing)} of other resources — ${Math.round(share * 100)}% of the bytes on the wire in that window.`,
        `Mientras se descargaba ${name(ctx, res)} (${ms(ctx, duration)}), la página también descargó ${bytes(ctx, competing)} de otros recursos: el ${Math.round(share * 100)}% de los bytes de esa ventana.`,
      ),
      evidence: offenders.map((o) => ({
        label: name(ctx, o.resource, 50),
        value: `${bytes(ctx, o.bytes)} ${tr(lang, 'in the window', 'en la ventana')}${o.resource.thirdParty ? tr(lang, ' (third party)', ' (tercero)') : ''}`,
        resourceId: o.resource.id,
      })),
      effects: effects(effect(ctx, 'lcp.loadDuration', saving, mechanism)),
      confidence: 0.5,
      investigation: [
        lazyCandidates.length
          ? tr(lang, 'Lazy-load the images that are not on the first screen.', 'Aplica carga diferida a las imágenes que no están en la primera pantalla.')
          : tr(lang, 'Delay what is not needed for the first screen (scripts, fonts, images below the fold).', 'Retrasa lo que no se necesita para la primera pantalla (scripts, fuentes, imágenes fuera de pantalla).'),
        tr(lang, 'Give the main image fetchpriority="high" so it wins the competition.', 'Da a la imagen principal fetchpriority="high" para que gane la competencia.'),
        tr(lang, 'Re-run with the same network profile and compare the image download time.', 'Vuelve a medir con el mismo perfil de red y compara el tiempo de descarga de la imagen.'),
      ],
      resources: [res.id, ...offenders.map((o) => o.resource.id)],
    };
    return finding.effects.length ? [finding] : [];
  },
};

export const uncompressedText: Analyzer = {
  id: 'uncompressed-text',
  analyze(ctx) {
    const { lang } = ctx;
    const candidates = ctx.snapshot.resources.filter((r) => {
      if (!isTextResource(r) || r.fromCache || r.failed) return false;
      if (r.contentEncoding && r.contentEncoding !== 'identity') return false;
      const size = r.resourceSize ?? r.transferSize ?? 0;
      if (size < 4000) return false;
      // Only flag when the transfer is not smaller than the decoded body (it really travelled uncompressed).
      return r.contentEncoding === 'identity' || (r.transferSize !== undefined && r.resourceSize !== undefined && r.transferSize >= r.resourceSize * 0.95);
    });
    if (!candidates.length) return [];
    const saved = (r: Resource) => (r.resourceSize ?? bytesOf(r)) * 0.7;
    const total = candidates.reduce((s, r) => s + saved(r), 0);
    if (total < 10_000) return [];
    const newEnds = new Map(candidates.map((r) => [r.id, r.endTime - ctx.derived.msForBytes(saved(r), r)]));
    const doc = candidates.find((r) => r.type === 'document');
    // A smaller HTML arrives earlier, and everything it reveals starts earlier by the same amount.
    const docGain = doc ? ctx.derived.msForBytes(saved(doc), doc) : 0;
    const fcpSaving = gateSaving(ctx, 'fcp.renderBlocking', newEnds) + docGain;
    const mechanism = tr(lang, 'Text resources sent without gzip/brotli take several times longer to download.', 'Los recursos de texto enviados sin gzip/brotli tardan varias veces más en descargarse.');
    const finding: Finding = {
      id: 'uncompressed-text',
      ruleId: 'uncompressed-text',
      category: 'network',
      title: tr(lang, `${candidates.length} text file(s) sent without compression`, `${candidates.length} archivo(s) de texto sin compresión`),
      explanation: tr(
        lang,
        `HTML, CSS, JavaScript and JSON compress to about a third. These files travelled uncompressed: about ${bytes(ctx, total)} could be saved.`,
        `HTML, CSS, JavaScript y JSON se comprimen a cerca de un tercio. Estos archivos viajaron sin comprimir: se podrían ahorrar unos ${bytes(ctx, total)}.`,
      ),
      evidence: candidates.slice(0, 8).map((r) => ({ label: name(ctx, r, 50), value: bytes(ctx, r.resourceSize ?? bytesOf(r)), resourceId: r.id })),
      effects: effects(
        effect(ctx, 'fcp.renderBlocking', fcpSaving, mechanism),
        effect(ctx, 'load.network', ctx.derived.msForBytes(candidates.filter((r) => beforeLoad(ctx, r)).reduce((s, r) => s + saved(r), 0)), mechanism),
      ),
      confidence: 0.7,
      investigation: [
        tr(lang, 'Enable brotli (or gzip) on the server or CDN for text types.', 'Activa brotli (o gzip) en el servidor o la CDN para los tipos de texto.'),
        tr(lang, 'Check the Content-Encoding response header after the change.', 'Revisa el encabezado de respuesta Content-Encoding después del cambio.'),
      ],
      resources: candidates.map((r) => r.id),
    };
    return [finding];
  },
};

/** Static resources without a useful cache lifetime: no effect on this load, only on repeat visits. */
export const cachePolicy: Analyzer = {
  id: 'cache-policy',
  analyze(ctx) {
    const { lang } = ctx;
    const statics = ctx.snapshot.resources.filter((r) => {
      if (!['script', 'stylesheet', 'image', 'font'].includes(r.type) || r.fromCache || r.failed) return false;
      if (r.cacheControl === undefined) return false; // unknown headers: say nothing
      const cc = r.cacheControl.toLowerCase();
      if (cc.includes('immutable')) return false;
      const maxAge = /max-age=(\d+)/.exec(cc);
      return cc.includes('no-store') || cc.includes('no-cache') || !maxAge || Number(maxAge[1]) < 86_400;
    });
    const weight = statics.reduce((s, r) => s + bytesOf(r), 0);
    if (statics.length < 3 || weight < 100_000) return [];
    return [
      {
        id: 'cache-policy',
        ruleId: 'cache-policy',
        category: 'network',
        title: tr(lang, `${statics.length} static files with a short cache lifetime (${bytes(ctx, weight)})`, `${statics.length} archivos estáticos con caché corta (${bytes(ctx, weight)})`),
        explanation: tr(
          lang,
          'These files do not change on every deploy, but the browser must download or revalidate them on the next visit.',
          'Estos archivos no cambian en cada despliegue, pero el navegador debe descargarlos o revalidarlos en la próxima visita.',
        ),
        evidence: statics.slice(0, 8).map((r) => ({ label: name(ctx, r, 50), value: r.cacheControl || '—', resourceId: r.id })),
        effects: [],
        confidence: 0.7,
        investigation: [
          tr(lang, 'Use hashed file names and Cache-Control: max-age=31536000, immutable.', 'Usa nombres de archivo con hash y Cache-Control: max-age=31536000, immutable.'),
          tr(lang, 'Measure a repeat visit (warm cache) to see the difference.', 'Mide una visita repetida (caché caliente) para ver la diferencia.'),
        ],
        resources: statics.map((r) => r.id),
      },
    ];
  },
};
