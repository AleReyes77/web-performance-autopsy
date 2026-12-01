// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * The causal engine.
 *
 *   cause (finding) ──estimate──▶ phase of a metric ──duration──▶ metric
 *
 * 1. Every finding claims part of one or more phases (its counterfactual estimate: "if this cause were
 *    removed, the phase would be this much shorter").
 * 2. Claims inside a phase can overlap (two causes explain the same milliseconds). When they add up to
 *    more than the phase, they are scaled down so a phase is never explained more than once.
 * 3. Each finding gets a comparable score from its de-duplicated savings, the weight of the metric, how
 *    bad the metric is and the confidence of the evidence. The top one is the probable bottleneck.
 * 4. What no finding claims is reported as "not explained by the evidence" — the engine never pretends.
 *
 * See docs/CAUSAL-MODEL.md for the reasoning behind every constant.
 */
import type { Derived } from './derive.js';
import { labels, metricShort, phaseLabel, tr } from './i18n.js';
import type {
  CausalEdge,
  CausalGraph,
  CausalNode,
  Finding,
  Lang,
  MetricBreakdown,
  MetricId,
  PageSnapshot,
  Phase,
  PhaseId,
  RankedFinding,
} from './types.js';
import { excess, formatMetric, rate, THRESHOLDS } from './util.js';

/** Relative importance of each metric for the user's experience of the load. */
export const METRIC_WEIGHT: Record<MetricId, number> = { lcp: 0.35, tbt: 0.25, cls: 0.2, fcp: 0.15, inp: 0.25, ttfb: 0.05, load: 0.1 };
/** Size of a "meaningful" improvement per metric (normalizes ms vs CLS units). */
export const METRIC_SCALE: Record<MetricId, number> = { lcp: 1000, fcp: 1000, tbt: 300, cls: 0.1, inp: 200, ttfb: 600, load: 2000 };
const SEVERITY = { good: 0.5, 'needs-improvement': 1, poor: 1.5 } as const;

export interface CausalModel {
  ranked: RankedFinding[];
  observations: Finding[];
  breakdowns: MetricBreakdown[];
  graph: CausalGraph;
  primaryMetric?: MetricId;
}

function metricValue(derived: Derived, metric: MetricId): number | undefined {
  switch (metric) {
    case 'lcp':
      return derived.lcp;
    case 'fcp':
      return derived.fcp;
    case 'cls':
      return derived.cls;
    case 'tbt':
      return derived.tbt;
    case 'ttfb':
      return derived.ttfb;
    case 'load':
      return derived.load;
    default:
      return undefined;
  }
}

/** How much a phase can be explained: its duration, or the metric value for TBT and CLS. */
function capacity(derived: Derived, phase: PhaseId, start: number, end: number): number {
  if (phase === 'tbt.mainThread') return derived.tbt ?? 0;
  if (phase === 'cls.shifts') return derived.cls ?? 0;
  return Math.max(0, end - start);
}

export function buildCausalModel(findings: Finding[], derived: Derived, snapshot: PageSnapshot, lang: Lang): CausalModel {
  // 1–2. Allocate each phase among the findings that claim it.
  const allocated = new Map<Finding, Map<PhaseId, number>>();
  const phases: Phase[] = [];
  const breakdowns: MetricBreakdown[] = [];
  const hasLcp = derived.lcp !== undefined;

  for (const [metric, spans] of Object.entries(derived.phases) as [MetricId, NonNullable<Derived['phases'][MetricId]>][]) {
    if (metric === 'load' && hasLcp) continue; // the load event is only explained when nothing better exists
    const value = metricValue(derived, metric);
    if (value === undefined) continue;
    const metricPhases: Phase[] = [];
    for (const span of spans) {
      const cap = capacity(derived, span.id, span.start, span.end);
      const claims = findings.flatMap((f) => f.effects.filter((e) => e.phase === span.id).map((e) => ({ f, e })));
      const total = claims.reduce((s, c) => s + c.e.estimate, 0);
      const factor = total > cap && total > 0 ? cap / total : 1;
      const attributions = claims
        .map(({ f, e }) => {
          const share = e.estimate * factor;
          const perFinding = allocated.get(f) ?? new Map<PhaseId, number>();
          perFinding.set(span.id, (perFinding.get(span.id) ?? 0) + share);
          allocated.set(f, perFinding);
          return { findingId: f.id, title: f.title, ms: round(share, metric === 'cls' ? 3 : 0), confidence: f.confidence };
        })
        .sort((a, b) => b.ms - a.ms);
      const explained = attributions.reduce((s, a) => s + a.ms, 0);
      const phase: Phase = {
        id: span.id,
        label: phaseLabel(span.id, lang),
        start: round(span.start),
        end: round(span.end),
        duration: round(metric === 'cls' ? cap : span.end - span.start, metric === 'cls' ? 3 : 0),
        attributions,
        unexplained: round(Math.max(0, cap - explained), metric === 'cls' ? 3 : 0),
      };
      metricPhases.push(phase);
      phases.push(phase);
    }
    const explainedTotal = metricPhases.reduce((s, p) => s + p.attributions.reduce((x, a) => x + a.ms, 0), 0);
    const over = value - THRESHOLDS[metric][0];
    breakdowns.push({
      metric,
      value: round(value, metric === 'cls' ? 3 : 0),
      phases: metricPhases,
      explainedFraction: over <= 0 ? 1 : round(Math.min(1, explainedTotal / over), 2),
    });
  }

  // 3. Score every finding from its de-duplicated savings.
  const ranked: RankedFinding[] = [];
  const observations: Finding[] = [];
  for (const f of findings) {
    const perPhase = allocated.get(f);
    const savings: Partial<Record<MetricId, number>> = {};
    if (perPhase) {
      for (const [phase, amount] of perPhase) {
        const metric = phase.split('.')[0] as MetricId;
        savings[metric] = (savings[metric] ?? 0) + amount;
      }
    }
    let score = 0;
    for (const [metric, saving] of Object.entries(savings) as [MetricId, number][]) {
      const value = metricValue(derived, metric);
      const severity = value === undefined ? 1 : SEVERITY[rate(metric, value)];
      const weight = metric === 'load' && hasLcp ? 0.03 : METRIC_WEIGHT[metric];
      score += weight * severity * Math.min(1.5, saving / METRIC_SCALE[metric]);
      savings[metric] = round(saving, metric === 'cls' ? 3 : 0);
    }
    score = round(score * f.confidence * 100, 1);
    if (score <= 0) observations.push(f);
    else ranked.push({ ...f, rank: 0, score, savings });
  }
  ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  ranked.forEach((f, i) => (f.rank = i + 1));

  // Primary metric: the measured lab metric furthest beyond its "good" threshold.
  const candidates: MetricId[] = hasLcp ? ['lcp', 'cls', 'tbt', 'fcp', 'ttfb'] : ['load', 'fcp', 'ttfb', 'cls', 'tbt'];
  let primaryMetric: MetricId | undefined;
  let worst = -1;
  for (const metric of candidates) {
    const value = metricValue(derived, metric);
    if (value === undefined) continue;
    const e = excess(metric, value) * (metric === 'lcp' ? 1.15 : 1); // LCP wins ties: it is what users wait for
    if (e > worst) {
      worst = e;
      primaryMetric = metric;
    }
  }
  if (worst <= 0) primaryMetric = candidates.find((m) => metricValue(derived, m) !== undefined);

  return { ranked, observations, breakdowns, graph: buildGraph(ranked, breakdowns, lang), primaryMetric };
}

function buildGraph(ranked: RankedFinding[], breakdowns: MetricBreakdown[], lang: Lang): CausalGraph {
  const nodes: CausalNode[] = [];
  const edges: CausalEdge[] = [];
  const present = new Set(ranked.map((f) => f.id));
  for (const b of breakdowns) {
    nodes.push({ id: b.metric, kind: 'metric', label: metricShort(b.metric), value: b.value, rating: rate(b.metric, b.value) });
    for (const p of b.phases) {
      nodes.push({ id: p.id, kind: 'phase', label: p.label, value: p.duration });
      edges.push({ from: p.id, to: b.metric, weight: p.duration, confidence: 1, mechanism: tr(lang, 'phase of the metric', 'fase de la métrica') });
      for (const a of p.attributions) {
        const finding = ranked.find((f) => f.id === a.findingId);
        const effect = finding?.effects.find((e) => e.phase === p.id);
        if (!finding || !effect || a.ms <= 0) continue;
        edges.push({ from: finding.id, to: p.id, weight: a.ms, confidence: finding.confidence, mechanism: effect.mechanism });
      }
    }
  }
  for (const f of ranked) {
    nodes.push({ id: f.id, kind: 'cause', label: f.title, value: f.score });
    for (const target of f.leadsTo ?? []) {
      if (!present.has(target)) continue;
      edges.push({ from: f.id, to: target, weight: 0, confidence: Math.min(f.confidence, 0.6), mechanism: tr(lang, 'feeds this cause', 'alimenta esta causa') });
    }
  }
  return { nodes, edges };
}

/**
 * Cause → cause links: a finding that touches a request inside another finding's chain feeds it
 * (e.g. a slow API whose response reveals the LCP image, a third-party script that injects a shift).
 */
export function linkFindings(findings: Finding[], excludeIds: (string | undefined)[] = []): void {
  const excluded = new Set(excludeIds.filter(Boolean));
  const targets = findings.filter((f) => f.ruleId === 'lcp-late-discovery' || f.ruleId === 'layout-shift');
  for (const target of targets) {
    const inChain = new Set((target.resources ?? []).filter((id) => !excluded.has(id)));
    if (!inChain.size) continue;
    for (const f of findings) {
      if (f === target || f.ruleId === target.ruleId) continue;
      if ((f.resources ?? []).some((id) => inChain.has(id))) f.leadsTo = [...new Set([...(f.leadsTo ?? []), target.id])];
    }
  }
}

export function headline(primary: MetricId | undefined, derived: Derived, ranked: RankedFinding[], lang: Lang): string {
  const l = labels(lang);
  if (!primary) return tr(lang, 'Not enough evidence to measure the page.', 'No hay evidencia suficiente para medir la página.');
  const value = metricValue(derived, primary)!;
  const rating = rate(primary, value);
  const v = formatMetric(primary, value, lang);
  const target = formatMetric(primary, THRESHOLDS[primary][0], lang);
  const ratingText = { good: tr(lang, 'good', 'bueno'), 'needs-improvement': tr(lang, 'needs improvement', 'mejorable'), poor: tr(lang, 'poor', 'malo') }[rating];
  if (rating === 'good') {
    const parts = (['lcp', 'cls', 'tbt'] as MetricId[])
      .map((m) => [m, metricValue(derived, m)] as const)
      .filter(([, x]) => x !== undefined)
      .map(([m, x]) => `${metricShort(m)} ${formatMetric(m, x!, lang)}`);
    const base = tr(lang, `The page loads well: ${parts.join(', ') || `${metricShort(primary)} ${v}`}.`, `La página carga bien: ${parts.join(', ') || `${metricShort(primary)} ${v}`}.`);
    return ranked.length ? `${base} ${tr(lang, 'Remaining opportunities are listed below.', 'Abajo quedan oportunidades de mejora.')}` : base;
  }
  const suffix = `(${metricShort(primary)} ${ratingText}; ${l.target} ≤ ${target})`;
  switch (primary) {
    case 'lcp':
      return tr(lang, `The page takes ${v} to show its main content ${suffix}.`, `La página tarda ${v} en mostrar el contenido principal ${suffix}.`);
    case 'fcp':
      return tr(lang, `Nothing appears on screen for ${v} ${suffix}.`, `No aparece nada en pantalla durante ${v} ${suffix}.`);
    case 'cls':
      return tr(lang, `The layout jumps while the page loads: CLS ${v} ${suffix}.`, `El diseño salta mientras la página carga: CLS ${v} ${suffix}.`);
    case 'tbt':
      return tr(lang, `The page is unresponsive for ${v} while it loads ${suffix}.`, `La página no responde durante ${v} mientras carga ${suffix}.`);
    case 'ttfb':
      return tr(lang, `The server takes ${v} to start answering ${suffix}.`, `El servidor tarda ${v} en empezar a responder ${suffix}.`);
    case 'load':
      return tr(lang, `The page takes ${v} to finish loading ${suffix}.`, `La página tarda ${v} en terminar de cargar ${suffix}.`);
    default:
      return `${metricShort(primary)} ${v} ${suffix}`;
  }
}

function round(value: number, digits = 0): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
