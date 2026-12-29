// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Layout shifts: the shifted element is the victim, not the cause. The cause is found by what happened
 * just before the shift (an image without dimensions finished, a font swapped, an API response or a
 * third-party script injected content) or by a hint from another tool.
 */
import { tr } from '../i18n.js';
import type { Analyzer, AnalyzerContext, Finding, LayoutShift, Resource } from '../types.js';
import { isApiRequest } from '../util.js';
import { effect, effects, ms, name } from './helpers.js';

type CauseKind = 'unsized-media' | 'web-font' | 'injected-content' | 'third-party' | 'unknown';

interface Diagnosis {
  kind: CauseKind;
  confidence: number;
  resource?: Resource;
}

export function diagnoseShift(ctx: AnalyzerContext, shift: LayoutShift): Diagnosis {
  for (const hint of shift.causeHints ?? []) {
    if (/unsized|explicit size|dimension|without.{0,80}size/i.test(hint)) return { kind: 'unsized-media', confidence: 0.8 };
    if (/font/i.test(hint)) return { kind: 'web-font', confidence: 0.7 };
    if (/inject|iframe/i.test(hint)) return { kind: 'injected-content', confidence: 0.6 };
  }
  const images = ctx.snapshot.images ?? [];
  for (const source of shift.sources) {
    const tag = source.tag?.toUpperCase();
    if ((tag === 'IMG' || tag === 'VIDEO' || tag === 'IFRAME') && source.selector) {
      const info = images.find((i) => i.selector === source.selector);
      if (info && info.hasDimensions === false) {
        return { kind: 'unsized-media', confidence: 0.75, resource: ctx.snapshot.resources.find((r) => r.url === info.url) };
      }
    }
  }
  const t = shift.time;
  if (t === undefined) return { kind: 'unknown', confidence: 0.3 };
  const finishedBefore = (r: Resource, window: number) => r.endTime <= t + 5 && t - r.endTime <= window;
  // The browser learns an image's size from its first bytes; the shift follows shortly after.
  const sizeKnownBefore = (r: Resource) => r.responseStart !== undefined && r.responseStart <= t + 5 && t - r.responseStart <= 300;
  const unsized = new Set(images.filter((i) => i.hasDimensions === false).map((i) => i.url));
  const candidates: [CauseKind, number, (r: Resource) => boolean][] = [
    ['unsized-media', 0.7, (r) => r.type === 'image' && unsized.has(r.url) && (finishedBefore(r, 250) || sizeKnownBefore(r))],
    ['web-font', 0.5, (r) => r.type === 'font' && finishedBefore(r, 150)],
    ['injected-content', 0.5, (r) => isApiRequest(r) && finishedBefore(r, 600)],
    ['third-party', 0.45, (r) => r.thirdParty === true && (r.type === 'script' || r.type === 'other') && finishedBefore(r, 600)],
  ];
  for (const [kind, confidence, test] of candidates) {
    const matches = ctx.snapshot.resources.filter(test).sort((a, b) => b.endTime - a.endTime);
    if (matches[0]) return { kind, confidence, resource: matches[0] };
  }
  return { kind: 'unknown', confidence: 0.3 };
}

const TEXT: Record<CauseKind, { title: [string, string]; why: [string, string]; fix: [string, string][] }> = {
  'unsized-media': {
    title: ['images or media without dimensions', 'imágenes o multimedia sin dimensiones'],
    why: [
      'The browser did not know the size of the media until it loaded, so it reserved no space and pushed the content down.',
      'El navegador no conocía el tamaño del elemento hasta que cargó, así que no reservó espacio y empujó el contenido hacia abajo.',
    ],
    fix: [
      ['Add width and height attributes (or CSS aspect-ratio) to every <img>, <video> and <iframe>.', 'Agrega atributos width y height (o aspect-ratio en CSS) a cada <img>, <video> e <iframe>.'],
      ['Reload with the same viewport and check that CLS drops.', 'Recarga con el mismo viewport y comprueba que baje el CLS.'],
    ],
  },
  'web-font': {
    title: ['web font swap', 'cambio de fuente web'],
    why: [
      'The text was laid out with a fallback font and re-flowed when the web font arrived with different metrics.',
      'El texto se dibujó con una fuente de respaldo y se reacomodó cuando llegó la fuente web con otras medidas.',
    ],
    fix: [
      ['Match the fallback font metrics (size-adjust, ascent-override) or use font-display: optional.', 'Iguala las medidas de la fuente de respaldo (size-adjust, ascent-override) o usa font-display: optional.'],
      ['Preload the font so it arrives before the first paint.', 'Precarga la fuente para que llegue antes del primer pintado.'],
    ],
  },
  'injected-content': {
    title: ['content inserted after an API response', 'contenido insertado tras una respuesta de API'],
    why: [
      'Content arrived from an API and was inserted above existing content without reserved space.',
      'Llegó contenido de una API y se insertó encima del contenido existente sin espacio reservado.',
    ],
    fix: [
      ['Reserve the space (min-height or a skeleton of the final size) before the data arrives.', 'Reserva el espacio (min-height o un esqueleto del tamaño final) antes de que lleguen los datos.'],
      ['Or render that content on the server.', 'O renderiza ese contenido en el servidor.'],
    ],
  },
  'third-party': {
    title: ['content injected by a third party', 'contenido inyectado por un tercero'],
    why: [
      'A third-party script (ads, widgets, banners) inserted content after the page was laid out.',
      'Un script de terceros (anuncios, widgets, banners) insertó contenido después de que la página ya estaba diseñada.',
    ],
    fix: [
      ['Reserve a fixed slot for the widget or ad, or show it as an overlay that does not push content.', 'Reserva un espacio fijo para el widget o anuncio, o muéstralo superpuesto sin empujar el contenido.'],
      ['Block the domain in DevTools and measure CLS without it.', 'Bloquea el dominio en DevTools y mide el CLS sin él.'],
    ],
  },
  unknown: {
    title: ['cause not identified', 'causa no identificada'],
    why: [
      'No resource finished right before these shifts; they usually come from timers in first- or third-party scripts, animations or CSS changes that insert or resize content.',
      'Ningún recurso terminó justo antes de estos saltos; suelen venir de temporizadores en scripts propios o de terceros, animaciones o cambios de CSS que insertan o redimensionan contenido.',
    ],
    fix: [
      ['Use DevTools → Performance → "Layout shifts" track to see the moving nodes.', 'Usa DevTools → Performance → pista "Layout shifts" para ver los nodos que se mueven.'],
      ['Animate with transform instead of top/left/height.', 'Anima con transform en lugar de top/left/height.'],
    ],
  },
};

export const layoutShifts: Analyzer = {
  id: 'layout-shift',
  analyze(ctx) {
    const { lang } = ctx;
    const window = ctx.derived.clsWindow;
    if (!window.length || (ctx.derived.cls ?? 0) < 0.01) return [];
    // Without timestamps (Lighthouse) the listed shifts can exceed the CLS session window: scale to CLS.
    const listed = window.reduce((s, x) => s + x.value, 0);
    const scale = listed > 0 && ctx.derived.cls !== undefined && listed > ctx.derived.cls ? ctx.derived.cls / listed : 1;
    const groups = new Map<CauseKind, { shifts: LayoutShift[]; diagnoses: Diagnosis[] }>();
    for (const shift of window) {
      const d = diagnoseShift(ctx, shift);
      const g = groups.get(d.kind) ?? { shifts: [], diagnoses: [] };
      g.shifts.push(shift);
      g.diagnoses.push(d);
      groups.set(d.kind, g);
    }
    const findings: Finding[] = [];
    for (const [kind, g] of groups) {
      const value = g.shifts.reduce((s, x) => s + x.value, 0) * scale;
      const text = TEXT[kind];
      const confidence = g.diagnoses.reduce((s, d) => s + d.confidence, 0) / g.diagnoses.length;
      const culprits = [...new Set(g.diagnoses.map((d) => d.resource).filter((r): r is Resource => r !== undefined))];
      const selectors = [...new Set(g.shifts.flatMap((s) => s.sources.map((src) => src.selector ?? src.tag ?? '?')))];
      const mechanism = tr(lang, text.why[0], text.why[1]);
      const display = value.toFixed(2);
      findings.push({
        id: `layout-shift:${kind}`,
        ruleId: 'layout-shift',
        category: 'layout',
        title: tr(lang, `Layout shift: ${text.title[0]} (CLS +${display})`, `Salto de diseño: ${text.title[1]} (CLS +${display.replace('.', ',')})`),
        explanation: tr(
          lang,
          `${g.shifts.length} shift(s) worth ${display} of CLS. ${text.why[0]}`,
          `${g.shifts.length} salto(s) que suman ${display.replace('.', ',')} de CLS. ${text.why[1]}`,
        ),
        evidence: [
          ...g.shifts.slice(0, 5).map((s) => ({
            label: s.time !== undefined ? ms(ctx, s.time) : tr(lang, 'Shift', 'Salto'),
            value: `+${s.value.toFixed(3)} — ${s.sources.map((src) => src.selector ?? src.tag ?? '?').slice(0, 3).join(', ') || '?'}`,
          })),
          ...culprits.slice(0, 3).map((r) => ({ label: tr(lang, 'Probable trigger', 'Disparador probable'), value: `${name(ctx, r, 50)} (${tr(lang, 'finished at', 'terminó a los')} ${ms(ctx, r.endTime)})`, resourceId: r.id })),
          ...(selectors.length > 3 ? [{ label: tr(lang, 'Moved elements', 'Elementos movidos'), value: selectors.slice(0, 6).join(', ') }] : []),
        ],
        effects: effects(effect(ctx, 'cls.shifts', value, mechanism)),
        confidence: Math.round(confidence * 100) / 100,
        investigation: text.fix.map(([en, es]) => tr(lang, en, es)),
        resources: culprits.map((r) => r.id),
      });
    }
    return findings;
  },
};
