// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Before/after comparison: did the change work, was the difference larger than the measurement noise,
 * and did the engine's predicted savings match what was measured? This closes the evidence loop.
 */
import { metricShort, tr } from './i18n.js';
import type { AutopsyReport, Lang, MetricId, Rating, RankedFinding } from './types.js';
import { formatMetric, rate } from './util.js';

export type Verdict = 'improved' | 'regressed' | 'within-noise' | 'missing';

export interface MetricDelta {
  id: MetricId;
  before?: number;
  after?: number;
  delta?: number;
  ratingBefore?: Rating;
  ratingAfter?: Rating;
  noise: number;
  verdict: Verdict;
}

export interface PredictionCheck {
  metric: MetricId;
  predicted: number;
  measured: number;
  /** measured / predicted (1 = the estimate was exact). */
  ratio: number;
}

export interface Comparison {
  schemaVersion: 1;
  lang: Lang;
  before: { url: string; collectedAt?: string; bottleneck?: string };
  after: { url: string; collectedAt?: string; bottleneck?: string };
  metrics: MetricDelta[];
  resolved: { id: string; title: string; savings: RankedFinding['savings'] }[];
  persisting: { id: string; title: string; scoreBefore: number; scoreAfter: number }[];
  introduced: { id: string; title: string; score: number }[];
  predictions: PredictionCheck[];
  summary: string;
}

const ORDER: MetricId[] = ['lcp', 'fcp', 'cls', 'tbt', 'inp', 'ttfb', 'load'];

/** Default run-to-run noise when the reports carry no spread (lab measurements vary). */
function defaultNoise(metric: MetricId, before: number): number {
  switch (metric) {
    case 'cls':
      return 0.02;
    case 'tbt':
      return Math.max(50, before * 0.2);
    case 'inp':
      return 50;
    case 'ttfb':
      return Math.max(50, before * 0.1);
    case 'load':
      return Math.max(150, before * 0.1);
    default:
      return Math.max(100, before * 0.08);
  }
}

function ranked(report: AutopsyReport): RankedFinding[] {
  return [...(report.bottleneck ? [report.bottleneck] : []), ...report.secondary, ...report.others];
}

export function compareReports(before: AutopsyReport, after: AutopsyReport, langOverride?: Lang): Comparison {
  const lang = langOverride ?? after.lang ?? 'en';
  const metrics: MetricDelta[] = [];
  for (const id of ORDER) {
    const b = before.metrics.find((m) => m.id === id);
    const a = after.metrics.find((m) => m.id === id);
    if (!b && !a) continue;
    if (!b || !a) {
      metrics.push({ id, ...(b ? { before: b.value } : {}), ...(a ? { after: a.value } : {}), noise: 0, verdict: 'missing' });
      continue;
    }
    const delta = a.value - b.value;
    const noise = Math.max(b.spread ?? 0, a.spread ?? 0, defaultNoise(id, b.value));
    const verdict: Verdict = Math.abs(delta) <= noise ? 'within-noise' : delta < 0 ? 'improved' : 'regressed';
    metrics.push({
      id,
      before: b.value,
      after: a.value,
      delta: id === 'cls' ? Math.round(delta * 1000) / 1000 : Math.round(delta),
      ratingBefore: rate(id, b.value),
      ratingAfter: rate(id, a.value),
      noise: id === 'cls' ? noise : Math.round(noise),
      verdict,
    });
  }

  const beforeFindings = ranked(before);
  const afterFindings = ranked(after);
  const afterIds = new Map(afterFindings.map((f) => [f.id, f]));
  const beforeIds = new Set(beforeFindings.map((f) => f.id));
  const resolved = beforeFindings.filter((f) => !afterIds.has(f.id)).map((f) => ({ id: f.id, title: f.title, savings: f.savings }));
  const persisting = beforeFindings
    .filter((f) => afterIds.has(f.id))
    .map((f) => ({ id: f.id, title: afterIds.get(f.id)!.title, scoreBefore: f.score, scoreAfter: afterIds.get(f.id)!.score }));
  const introduced = afterFindings.filter((f) => !beforeIds.has(f.id)).map((f) => ({ id: f.id, title: f.title, score: f.score }));

  const predicted = new Map<MetricId, number>();
  for (const f of resolved) for (const [m, v] of Object.entries(f.savings) as [MetricId, number][]) predicted.set(m, (predicted.get(m) ?? 0) + v);
  const predictions: PredictionCheck[] = [];
  for (const [metric, p] of predicted) {
    const d = metrics.find((m) => m.id === metric);
    if (!d || d.delta === undefined || p <= 0) continue;
    const measured = -d.delta;
    predictions.push({ metric, predicted: p, measured, ratio: Math.round((measured / p) * 100) / 100 });
  }

  const comparison: Comparison = {
    schemaVersion: 1,
    lang,
    before: { url: before.page.finalUrl ?? before.page.url, ...(before.page.collectedAt ? { collectedAt: before.page.collectedAt } : {}), ...(before.bottleneck ? { bottleneck: before.bottleneck.title } : {}) },
    after: { url: after.page.finalUrl ?? after.page.url, ...(after.page.collectedAt ? { collectedAt: after.page.collectedAt } : {}), ...(after.bottleneck ? { bottleneck: after.bottleneck.title } : {}) },
    metrics,
    resolved,
    persisting,
    introduced,
    predictions,
    summary: '',
  };
  comparison.summary = summarize(comparison, lang);
  return comparison;
}

function summarize(c: Comparison, lang: Lang): string {
  const primary = c.metrics.find((m) => m.id === 'lcp' && m.verdict !== 'missing') ?? c.metrics.find((m) => m.verdict !== 'missing');
  const parts: string[] = [];
  if (primary && primary.before !== undefined && primary.after !== undefined) {
    const b = formatMetric(primary.id, primary.before, lang);
    const a = formatMetric(primary.id, primary.after, lang);
    const name = metricShort(primary.id);
    if (primary.verdict === 'improved') parts.push(tr(lang, `${name} improved from ${b} to ${a}.`, `${name} mejoró de ${b} a ${a}.`));
    else if (primary.verdict === 'regressed') parts.push(tr(lang, `${name} got worse: ${b} → ${a}.`, `${name} empeoró: ${b} → ${a}.`));
    else parts.push(tr(lang, `${name} did not change beyond measurement noise (${b} → ${a}).`, `${name} no cambió más allá del ruido de medición (${b} → ${a}).`));
  }
  parts.push(
    tr(
      lang,
      `${c.resolved.length} cause(s) resolved, ${c.persisting.length} still present, ${c.introduced.length} new.`,
      `${c.resolved.length} causa(s) resuelta(s), ${c.persisting.length} todavía presente(s), ${c.introduced.length} nueva(s).`,
    ),
  );
  const p = c.predictions.find((x) => x.metric === primary?.id) ?? c.predictions[0];
  if (p) {
    parts.push(
      tr(
        lang,
        `Predicted ${metricShort(p.metric)} saving: ${formatMetric(p.metric, p.predicted, lang)}; measured: ${formatMetric(p.metric, p.measured, lang)}.`,
        `Ahorro previsto en ${metricShort(p.metric)}: ${formatMetric(p.metric, p.predicted, lang)}; medido: ${formatMetric(p.metric, p.measured, lang)}.`,
      ),
    );
  }
  return parts.join(' ');
}
