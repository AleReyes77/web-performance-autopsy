// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Image causes: heavy or oversized images (above all the LCP image), lazy-loaded or unprioritized LCP image. */
import { tr } from '../i18n.js';
import type { Analyzer, AnalyzerContext, Finding, ImageInfo, Resource } from '../types.js';
import { bytesOf, imageFormat } from '../util.js';
import { beforeLoad, bytes, effect, effects, keyOf, ms, name, phase, phaseDuration } from './helpers.js';

/** Expected size ratio after converting to a modern format (conservative, see docs/CAUSAL-MODEL.md). */
const FORMAT_FACTOR: Record<string, number> = { jpeg: 0.7, png: 0.5, gif: 0.35, bmp: 0.1, tiff: 0.1, webp: 0.85 };
/** Bytes per pixel of a well-compressed photo in a modern format. */
const TARGET_BYTES_PER_PIXEL = 0.2;
/** Beyond 2x, extra pixel density is hardly visible. */
const MAX_USEFUL_DPR = 2;

export interface ImageWaste {
  resource: Resource;
  info?: ImageInfo;
  format: string;
  bytes: number;
  optimal: number;
  wasted: number;
  neededWidth?: number;
  neededHeight?: number;
  reasons: ('dimensions' | 'format' | 'compression')[];
}

export function imageInfoFor(ctx: AnalyzerContext, resource: Resource): ImageInfo | undefined {
  return ctx.snapshot.images?.find((i) => i.url === resource.url);
}

export function imageWaste(ctx: AnalyzerContext, resource: Resource): ImageWaste | undefined {
  const size = bytesOf(resource);
  const format = imageFormat(resource);
  if (size <= 0 || format === 'svg' || format === 'svg+xml' || resource.fromCache) return undefined;
  const info = imageInfoFor(ctx, resource);
  const reasons: ImageWaste['reasons'] = [];
  let optimal = size;

  if (info?.wastedBytesHint !== undefined) {
    optimal = Math.max(0, size - info.wastedBytesHint);
    reasons.push('compression');
  } else {
    const dpr = Math.min(MAX_USEFUL_DPR, ctx.snapshot.environment?.viewport?.deviceScaleFactor ?? 1);
    let neededWidth: number | undefined;
    let neededHeight: number | undefined;
    let resizeRatio = 1;
    if (info?.naturalWidth && info.naturalHeight && info.displayWidth && info.displayHeight) {
      neededWidth = Math.ceil(info.displayWidth * dpr);
      neededHeight = Math.ceil(info.displayHeight * dpr);
      const natural = info.naturalWidth * info.naturalHeight;
      const needed = neededWidth * neededHeight;
      resizeRatio = Math.min(1, needed / natural);
      if (resizeRatio < 0.7) reasons.push('dimensions');
    }
    const formatFactor = FORMAT_FACTOR[format] ?? 1;
    if (formatFactor < 1) reasons.push('format');
    optimal = size * resizeRatio * formatFactor;
    if (neededWidth && neededHeight) {
      const budget = Math.max(15_000, neededWidth * neededHeight * TARGET_BYTES_PER_PIXEL);
      if (optimal > budget * 1.25) {
        optimal = budget;
        reasons.push('compression');
      }
    }
    const waste = Math.max(0, size - optimal);
    return { resource, info, format, bytes: size, optimal, wasted: waste, neededWidth, neededHeight, reasons };
  }
  return { resource, info, format, bytes: size, optimal, wasted: Math.max(0, size - optimal), reasons };
}

export const heavyImages: Analyzer = {
  id: 'heavy-image',
  analyze(ctx) {
    const { lang } = ctx;
    const lcpRes = ctx.derived.lcpResource;
    const findings: Finding[] = [];
    const images = ctx.snapshot.resources.filter((r) => r.type === 'image' && !r.failed);
    for (const resource of images) {
      const w = imageWaste(ctx, resource);
      if (!w) continue;
      const isLcp = resource === lcpRes;
      if (!(w.wasted > 60_000 || (isLcp && w.wasted > 25_000))) continue;

      const info = w.info;
      const dims =
        info?.naturalWidth && info.naturalHeight ? `${info.naturalWidth}×${info.naturalHeight}px` : undefined;
      const shown =
        info?.displayWidth && info.displayHeight ? `${Math.round(info.displayWidth)}×${Math.round(info.displayHeight)}px` : undefined;
      const download = resource.endTime - (resource.responseStart ?? resource.startTime);
      const savingMs = ctx.derived.msForBytes(w.wasted, resource);
      const mechanism = isLcp
        ? tr(lang, 'The main content is this image: it cannot be painted until its last byte arrives.', 'El contenido principal es esta imagen: no se puede pintar hasta que llegue su último byte.')
        : tr(lang, 'Extra bytes delay the load and compete for bandwidth with critical resources.', 'Los bytes extra retrasan la carga y compiten por el ancho de banda con recursos críticos.');

      const why: string[] = [];
      if (w.reasons.includes('dimensions') && dims && shown)
        why.push(tr(lang, `it is ${dims} but shown at ${shown}`, `mide ${dims} pero se muestra a ${shown}`));
      if (w.reasons.includes('format')) why.push(tr(lang, `it uses ${w.format.toUpperCase()}`, `usa ${w.format.toUpperCase()}`));
      if (w.reasons.includes('compression')) why.push(tr(lang, 'it is heavier than its size needs', 'pesa más de lo que su tamaño necesita'));

      const lcpValue = ctx.derived.lcp;
      const title = isLcp
        ? tr(lang, `Hero image: ${bytes(ctx, w.bytes)}`, `Imagen principal: ${bytes(ctx, w.bytes)}`)
        : tr(lang, `Heavy image: ${name(ctx, resource, 40)} (${bytes(ctx, w.bytes)})`, `Imagen pesada: ${name(ctx, resource, 40)} (${bytes(ctx, w.bytes)})`);
      const explanation = isLcp
        ? tr(
            lang,
            `The largest element on screen is the image ${name(ctx, resource)}. Downloading its ${bytes(ctx, w.bytes)} took ${ms(ctx, download)}${lcpValue ? ` of the ${ms(ctx, lcpValue)} LCP` : ''}${why.length ? `; ${why.join(', ')}` : ''}. A version sized for the screen in a modern format would weigh about ${bytes(ctx, w.optimal)}.`,
            `El elemento más grande en pantalla es la imagen ${name(ctx, resource)}. Descargar sus ${bytes(ctx, w.bytes)} tomó ${ms(ctx, download)}${lcpValue ? ` de los ${ms(ctx, lcpValue)} del LCP` : ''}${why.length ? `; ${why.join(', ')}` : ''}. Una versión del tamaño de la pantalla y en un formato moderno pesaría cerca de ${bytes(ctx, w.optimal)}.`,
          )
        : tr(
            lang,
            `${name(ctx, resource)} weighs ${bytes(ctx, w.bytes)}${why.length ? `; ${why.join(', ')}` : ''}. About ${bytes(ctx, w.wasted)} could be avoided.`,
            `${name(ctx, resource)} pesa ${bytes(ctx, w.bytes)}${why.length ? `; ${why.join(', ')}` : ''}. Se podrían evitar cerca de ${bytes(ctx, w.wasted)}.`,
          );

      const evidence = [
        { label: tr(lang, 'Transferred', 'Transferido'), value: bytes(ctx, w.bytes), resourceId: resource.id },
        { label: tr(lang, 'Download time', 'Tiempo de descarga'), value: ms(ctx, download) },
        { label: tr(lang, 'Format', 'Formato'), value: w.format.toUpperCase() || '?' },
        ...(dims ? [{ label: tr(lang, 'Intrinsic size', 'Tamaño real'), value: dims }] : []),
        ...(shown ? [{ label: tr(lang, 'Displayed size', 'Tamaño mostrado'), value: shown }] : []),
        { label: tr(lang, 'Estimated optimal weight', 'Peso óptimo estimado'), value: bytes(ctx, w.optimal) },
      ];
      const investigation = [
        tr(lang, `Compare image formats: encode AVIF and WebP next to the current ${w.format.toUpperCase()} at equal visual quality.`, `Compara formatos de imagen: codifica AVIF y WebP junto al ${w.format.toUpperCase()} actual con la misma calidad visual.`),
        w.neededWidth
          ? tr(lang, `Test image dimensions: about ${w.neededWidth}px wide is enough here; serve sizes with srcset/sizes.`, `Prueba las dimensiones: aquí bastan unos ${w.neededWidth}px de ancho; sirve varios tamaños con srcset/sizes.`)
          : tr(lang, 'Test image dimensions: serve sizes that match the screen with srcset/sizes.', 'Prueba las dimensiones: sirve tamaños acordes a la pantalla con srcset/sizes.'),
        ...(isLcp
          ? [tr(lang, 'Evaluate loading priority: fetchpriority="high" and no loading="lazy" for this image.', 'Evalúa la prioridad de carga: fetchpriority="high" y sin loading="lazy" en esta imagen.')]
          : [tr(lang, 'Lazy-load it if it is below the fold.', 'Cárgala de forma diferida (lazy) si está fuera de la primera pantalla.')]),
        tr(lang, 'Measure impact before and after changes with `perf-autopsy compare`.', 'Mide el impacto antes y después de los cambios con `perf-autopsy compare`.'),
      ];
      findings.push({
        id: `heavy-image:${keyOf(resource)}`,
        ruleId: 'heavy-image',
        category: 'images',
        title,
        explanation,
        evidence,
        effects: effects(
          isLcp ? effect(ctx, 'lcp.loadDuration', savingMs, mechanism) : undefined,
          effect(ctx, 'load.network', beforeLoad(ctx, resource) ? savingMs : 0, mechanism),
        ),
        confidence: w.info?.wastedBytesHint !== undefined ? 0.8 : w.reasons.includes('dimensions') ? 0.8 : 0.6,
        investigation,
        resources: [resource.id],
      });
    }
    return findings;
  },
};

export const lcpLazyLoaded: Analyzer = {
  id: 'lcp-lazy-loaded',
  analyze(ctx) {
    const { lang } = ctx;
    const res = ctx.derived.lcpResource;
    if (!res) return [];
    const info = imageInfoFor(ctx, res);
    if (info?.loading !== 'lazy') return [];
    const delay = phaseDuration(ctx, 'lcp.loadDelay');
    const mechanism = tr(lang, 'Lazy images are requested only after layout, never by the preload scanner.', 'Las imágenes lazy se piden recién después del diseño, nunca por el escáner de precarga.');
    const finding: Finding = {
      id: 'lcp-lazy-loaded',
      ruleId: 'lcp-lazy-loaded',
      category: 'images',
      title: tr(lang, 'The main image is lazy-loaded', 'La imagen principal tiene carga diferida (lazy)'),
      explanation: tr(
        lang,
        `The LCP image has loading="lazy", so the browser waited until layout to request it: ${ms(ctx, delay)} passed between the first byte and the request.`,
        `La imagen del LCP tiene loading="lazy", así que el navegador esperó al diseño para pedirla: pasaron ${ms(ctx, delay)} entre el primer byte y la petición.`,
      ),
      evidence: [
        { label: tr(lang, 'Image', 'Imagen'), value: name(ctx, res), resourceId: res.id },
        { label: tr(lang, 'Requested at', 'Pedida a los'), value: ms(ctx, res.startTime) },
        ...(info.selector ? [{ label: tr(lang, 'Element', 'Elemento'), value: info.selector }] : []),
      ],
      effects: effects(effect(ctx, 'lcp.loadDelay', Math.max(0, delay - 100), mechanism)),
      confidence: 0.85,
      investigation: [
        tr(lang, 'Remove loading="lazy" from the first-screen image and add fetchpriority="high".', 'Quita loading="lazy" de la imagen de la primera pantalla y agrega fetchpriority="high".'),
        tr(lang, 'Keep lazy loading for images below the fold.', 'Mantén la carga diferida para las imágenes fuera de la primera pantalla.'),
      ],
      resources: [res.id],
    };
    return finding.effects.length ? [finding] : [];
  },
};

export const lcpPriority: Analyzer = {
  id: 'lcp-priority',
  analyze(ctx) {
    const { lang } = ctx;
    const res = ctx.derived.lcpResource;
    if (!res || res.type !== 'image' || !res.priority) return [];
    const info = imageInfoFor(ctx, res);
    if (res.priority === 'High' || res.priority === 'VeryHigh' || info?.fetchPriority === 'high' || info?.loading === 'lazy') return [];
    const queueing = res.timing?.queueing ?? 0;
    const duration = phase(ctx, 'lcp.loadDuration');
    let contentionShare = 0;
    if (duration) {
      const { bytes: competing } = ctx.derived.bytesDuring(duration.start, duration.end, new Set([res.id]));
      if (competing > bytesOf(res)) contentionShare = 0.25 * (duration.end - duration.start);
    }
    const mechanism = tr(
      lang,
      'With a low initial priority the image waits behind other requests and shares bandwidth with them.',
      'Con prioridad inicial baja la imagen espera detrás de otras peticiones y comparte ancho de banda con ellas.',
    );
    const finding: Finding = {
      id: 'lcp-priority',
      ruleId: 'lcp-priority',
      category: 'images',
      title: tr(lang, `Main image requested with ${res.priority} priority`, `Imagen principal pedida con prioridad ${res.priority}`),
      explanation: tr(
        lang,
        `The browser did not know this image was the most important one: it started with ${res.priority} priority${queueing > 20 ? ` and waited ${ms(ctx, queueing)} in the queue` : ''}.`,
        `El navegador no sabía que esta imagen era la más importante: empezó con prioridad ${res.priority}${queueing > 20 ? ` y esperó ${ms(ctx, queueing)} en la cola` : ''}.`,
      ),
      evidence: [
        { label: tr(lang, 'Initial priority', 'Prioridad inicial'), value: res.priority, resourceId: res.id },
        ...(queueing > 0 ? [{ label: tr(lang, 'Queueing', 'En cola'), value: ms(ctx, queueing) }] : []),
      ],
      effects: effects(
        effect(ctx, 'lcp.loadDelay', queueing, mechanism, 20),
        effect(ctx, 'lcp.loadDuration', contentionShare, mechanism, 50),
      ),
      confidence: 0.5,
      investigation: [
        tr(lang, 'Add fetchpriority="high" to the LCP image (or a <link rel="preload" as="image" fetchpriority="high">).', 'Agrega fetchpriority="high" a la imagen del LCP (o un <link rel="preload" as="image" fetchpriority="high">).'),
        tr(lang, 'Measure LCP before and after; the gain is larger on slow connections.', 'Mide el LCP antes y después; la ganancia es mayor en conexiones lentas.'),
      ],
      resources: [res.id],
    };
    return finding.effects.length ? [finding] : [];
  },
};

