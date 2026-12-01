// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

import type { Category, Lang, MetricId, PhaseId, Rating, ResourceType } from './types.js';

/** Picks the text for the report language. Rule texts are written inline with `tr(lang, en, es)`. */
export function tr(lang: Lang, en: string, es: string): string {
  return lang === 'es' ? es : en;
}

export function parseLang(value: unknown): Lang | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  if (v.startsWith('es')) return 'es';
  if (v.startsWith('en')) return 'en';
  return undefined;
}

const METRIC_NAMES: Record<MetricId, [string, string]> = {
  lcp: ['Largest Contentful Paint', 'Largest Contentful Paint (contenido principal)'],
  fcp: ['First Contentful Paint', 'First Contentful Paint (primer contenido)'],
  cls: ['Cumulative Layout Shift', 'Cumulative Layout Shift (saltos de diseño)'],
  tbt: ['Total Blocking Time', 'Total Blocking Time (hilo principal bloqueado)'],
  inp: ['Interaction to Next Paint', 'Interaction to Next Paint (respuesta a interacciones)'],
  ttfb: ['Time to First Byte', 'Time to First Byte (primer byte)'],
  load: ['Load event', 'Evento load (carga completa)'],
};

export function metricName(metric: MetricId, lang: Lang): string {
  const [en, es] = METRIC_NAMES[metric];
  return tr(lang, en, es);
}

export function metricShort(metric: MetricId): string {
  return metric === 'load' ? 'Load' : metric.toUpperCase();
}

const PHASE_LABELS: Record<PhaseId, [string, string]> = {
  'lcp.ttfb': ['Time to first byte', 'Tiempo hasta el primer byte'],
  'lcp.loadDelay': ['Resource load delay', 'Retraso en pedir el recurso'],
  'lcp.loadDuration': ['Resource load duration', 'Duración de la descarga'],
  'lcp.renderDelay': ['Element render delay', 'Retraso en pintar el elemento'],
  'fcp.ttfb': ['Time to first byte', 'Tiempo hasta el primer byte'],
  'fcp.renderBlocking': ['First byte → first paint', 'Primer byte → primer pintado'],
  'tbt.mainThread': ['Main-thread blocking', 'Bloqueo del hilo principal'],
  'cls.shifts': ['Layout shifts', 'Saltos de diseño'],
  'load.network': ['Network until load', 'Red hasta el evento load'],
};

export function phaseLabel(phase: PhaseId, lang: Lang): string {
  const [en, es] = PHASE_LABELS[phase];
  return tr(lang, en, es);
}

export function ratingLabel(rating: Rating | undefined, lang: Lang): string {
  switch (rating) {
    case 'good':
      return tr(lang, 'good', 'bueno');
    case 'needs-improvement':
      return tr(lang, 'needs improvement', 'mejorable');
    case 'poor':
      return tr(lang, 'poor', 'malo');
    default:
      return '';
  }
}

const TYPE_LABELS: Record<ResourceType, [string, string]> = {
  document: ['HTML', 'HTML'],
  script: ['JavaScript', 'JavaScript'],
  stylesheet: ['CSS', 'CSS'],
  image: ['Images', 'Imágenes'],
  font: ['Fonts', 'Fuentes'],
  fetch: ['API (fetch)', 'API (fetch)'],
  xhr: ['API (XHR)', 'API (XHR)'],
  media: ['Media', 'Multimedia'],
  other: ['Other', 'Otros'],
};

export function typeLabel(type: ResourceType, lang: Lang): string {
  const [en, es] = TYPE_LABELS[type];
  return tr(lang, en, es);
}

const CATEGORY_LABELS: Record<Category, [string, string]> = {
  server: ['server', 'servidor'],
  network: ['network', 'red'],
  images: ['images', 'imágenes'],
  javascript: ['JavaScript', 'JavaScript'],
  rendering: ['rendering', 'renderizado'],
  layout: ['layout', 'diseño'],
  'third-party': ['third party', 'terceros'],
  api: ['API', 'API'],
  fonts: ['fonts', 'fuentes'],
};

export function categoryLabel(category: Category, lang: Lang): string {
  const pair = CATEGORY_LABELS[category];
  return pair ? tr(lang, pair[0], pair[1]) : category;
}

/** Section titles and fixed labels used by every renderer. */
export function labels(lang: Lang) {
  return {
    title: tr(lang, 'Web Performance Autopsy', 'Web Performance Autopsy'),
    investigation: tr(lang, 'Performance investigation', 'Investigación de rendimiento'),
    probableBottleneck: tr(lang, 'Probable bottleneck', 'Cuello de botella probable'),
    secondaryBottlenecks: tr(lang, 'Secondary bottlenecks', 'Cuellos de botella secundarios'),
    otherFindings: tr(lang, 'Other findings', 'Otros hallazgos'),
    observations: tr(lang, 'Observations (no measurable effect on the main metrics)', 'Observaciones (sin efecto medible en las métricas principales)'),
    suggestedInvestigation: tr(lang, 'Suggested investigation', 'Investigación sugerida'),
    evidence: tr(lang, 'Evidence', 'Evidencia'),
    why: tr(lang, 'Why', 'Por qué'),
    estimatedSaving: tr(lang, 'Estimated saving', 'Ahorro estimado'),
    confidence: tr(lang, 'confidence', 'confianza'),
    metrics: tr(lang, 'Metrics', 'Métricas'),
    fieldData: tr(lang, 'Real users (field data, p75)', 'Usuarios reales (datos de campo, p75)'),
    whereTimeGoes: tr(lang, 'Where the time goes', 'En qué se va el tiempo'),
    unexplained: tr(lang, 'not explained by the evidence', 'sin explicar por la evidencia'),
    explained: tr(lang, 'explained', 'explicado'),
    waterfall: tr(lang, 'Network waterfall', 'Cascada de red'),
    causalChain: tr(lang, 'Causal chain', 'Cadena causal'),
    thirdParties: tr(lang, 'Third parties', 'Terceros'),
    javascript: tr(lang, 'JavaScript', 'JavaScript'),
    layoutShifts: tr(lang, 'Layout shifts', 'Saltos de diseño'),
    warnings: tr(lang, 'Warnings', 'Advertencias'),
    page: tr(lang, 'Page', 'Página'),
    source: tr(lang, 'Evidence source', 'Fuente de la evidencia'),
    environment: tr(lang, 'Test conditions', 'Condiciones de la prueba'),
    requests: tr(lang, 'requests', 'peticiones'),
    transferred: tr(lang, 'transferred', 'transferidos'),
    unused: tr(lang, 'unused', 'sin usar'),
    mainThread: tr(lang, 'main thread', 'hilo principal'),
    noFindings: tr(lang, 'No significant problems found in the evidence.', 'No se encontraron problemas importantes en la evidencia.'),
    generatedBy: tr(lang, 'Generated by Web Performance Autopsy', 'Generado por Web Performance Autopsy'),
    runs: tr(lang, 'runs (median)', 'corridas (mediana)'),
    target: tr(lang, 'target', 'objetivo'),
    site: tr(lang, 'Site', 'Sitio'),
    bytes: tr(lang, 'Bytes', 'Bytes'),
    blocking: tr(lang, 'Render-blocking', 'Bloquea el render'),
    score: tr(lang, 'score', 'puntaje'),
  };
}

export function sourceLabel(source: string, lang: Lang): string {
  switch (source) {
    case 'browser':
      return tr(lang, 'live browser run (Chrome DevTools Protocol)', 'medición en navegador real (Chrome DevTools Protocol)');
    case 'har':
      return tr(lang, 'HAR file (network only)', 'archivo HAR (solo red)');
    case 'lighthouse':
      return tr(lang, 'Lighthouse / PageSpeed report', 'informe de Lighthouse / PageSpeed');
    default:
      return source;
  }
}
