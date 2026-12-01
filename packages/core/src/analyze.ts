// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

import { BUILT_IN_ANALYZERS, summarizeThirdParties } from './analyzers/index.js';
import { buildCausalModel, headline, linkFindings } from './causal.js';
import { derive, type Derived } from './derive.js';
import { parseLang } from './i18n.js';
import { normalizeSnapshot, toSnapshot } from './normalize.js';
import type {
  AnalyzeOptions,
  Analyzer,
  AnalyzerContext,
  AutopsyReport,
  Finding,
  MetricId,
  MetricValue,
  PageSnapshot,
  ReportContext,
  ResourceType,
  WaterfallRow,
} from './types.js';
import { bytesOf, displayUrl, rate, sum } from './util.js';
import { VERSION } from './version.js';

const MAX_WATERFALL_ROWS = 150;

/** Analyzes any supported input (snapshot object, HAR, Lighthouse/PageSpeed JSON). */
export function analyzeInput(input: unknown, options: AnalyzeOptions = {}): AutopsyReport {
  return analyze(toSnapshot(input), options);
}

/** Runs the autopsy on a snapshot: analyzers → causal model → report. */
export function analyze(input: PageSnapshot, options: AnalyzeOptions = {}): AutopsyReport {
  const snapshot = normalizeSnapshot(input);
  const lang = parseLang(options.lang) ?? 'en';
  const derived = derive(snapshot);
  const ctx: AnalyzerContext = { snapshot, derived, lang, options };
  const warnings = [...(snapshot.warnings ?? [])];
  const disabled = new Set(options.disabledRules ?? []);
  const plugins = options.plugins ?? [];

  const runners: { analyzer: Analyzer; plugin?: string }[] = [
    ...BUILT_IN_ANALYZERS.filter((a) => !disabled.has(a.id)).map((analyzer) => ({ analyzer })),
    ...plugins.flatMap((p) => (p.analyzers ?? []).filter((a) => !disabled.has(a.id)).map((analyzer) => ({ analyzer, plugin: p.name }))),
  ];

  const findings: Finding[] = [];
  const ids = new Set<string>();
  for (const { analyzer, plugin } of runners) {
    let produced: Finding[];
    try {
      produced = analyzer.analyze(ctx);
    } catch (error) {
      warnings.push(`Analyzer "${analyzer.id}"${plugin ? ` (plugin ${plugin})` : ''} failed: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    for (const f of Array.isArray(produced) ? produced : []) {
      if (!isFinding(f)) {
        warnings.push(`Analyzer "${analyzer.id}" returned an invalid finding; it was ignored.`);
        continue;
      }
      let id = f.id;
      for (let n = 2; ids.has(id); n++) id = `${f.id}#${n}`;
      ids.add(id);
      findings.push({ ...f, id, ...(plugin ? { plugin } : {}) });
    }
  }

  linkFindings(findings, [derived.lcpResource?.id, derived.document?.id]);
  const model = buildCausalModel(findings, derived, snapshot, lang);
  const secondaryCount = Math.max(0, options.secondaryCount ?? 3);
  const [bottleneck, ...rest] = model.ranked;
  const threshold = bottleneck ? Math.max(1, bottleneck.score * 0.1) : Infinity;
  const secondary = rest.filter((f) => f.score >= threshold).slice(0, secondaryCount);
  const others = rest.filter((f) => !secondary.includes(f));

  if (!snapshot.hasMainThreadData && snapshot.source !== 'har') {
    warnings.push('No main-thread data in the evidence: JavaScript execution could not be analyzed.');
  }

  let report: AutopsyReport = {
    schemaVersion: 1,
    tool: { name: 'web-performance-autopsy', version: VERSION },
    generatedAt: (options.now ?? new Date()).toISOString(),
    lang,
    page: {
      url: snapshot.url,
      ...(snapshot.finalUrl ? { finalUrl: snapshot.finalUrl } : {}),
      source: snapshot.source,
      ...(snapshot.collectedAt ? { collectedAt: snapshot.collectedAt } : {}),
      ...(snapshot.environment ? { environment: snapshot.environment } : {}),
      ...(snapshot.runs ? { runs: snapshot.runs } : {}),
    },
    metrics: metricValues(snapshot, derived),
    ...(snapshot.fieldMetrics?.length ? { fieldMetrics: snapshot.fieldMetrics } : {}),
    ...(model.primaryMetric ? { primaryMetric: model.primaryMetric } : {}),
    headline: headline(model.primaryMetric, derived, model.ranked, lang),
    ...(bottleneck ? { bottleneck } : {}),
    secondary,
    others,
    observations: model.observations,
    breakdowns: model.breakdowns,
    causalGraph: model.graph,
    context: buildContext(snapshot, derived, findings),
    warnings,
    plugins: plugins.map((p) => ({ name: p.name, version: p.version, tier: p.tier ?? 'community' })),
  };

  for (const plugin of plugins) {
    if (!plugin.transformReport) continue;
    try {
      report = plugin.transformReport(report, ctx) ?? report;
    } catch (error) {
      report.warnings.push(`Plugin "${plugin.name}" transformReport failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return report;
}

function isFinding(f: unknown): f is Finding {
  if (typeof f !== 'object' || f === null) return false;
  const x = f as Finding;
  return (
    typeof x.id === 'string' &&
    typeof x.ruleId === 'string' &&
    typeof x.title === 'string' &&
    typeof x.explanation === 'string' &&
    Array.isArray(x.evidence) &&
    Array.isArray(x.effects) &&
    Array.isArray(x.investigation) &&
    typeof x.confidence === 'number' &&
    x.confidence >= 0 &&
    x.confidence <= 1 &&
    x.effects.every((e) => typeof e.estimate === 'number' && Number.isFinite(e.estimate) && e.estimate >= 0)
  );
}

function metricValues(snapshot: PageSnapshot, derived: Derived): MetricValue[] {
  const values: [MetricId, number | undefined][] = [
    ['lcp', derived.lcp],
    ['fcp', derived.fcp],
    ['cls', derived.cls],
    ['tbt', derived.tbt],
    ['inp', snapshot.metrics.inp],
    ['ttfb', derived.ttfb],
    ['load', derived.load],
  ];
  return values
    .filter((v): v is [MetricId, number] => v[1] !== undefined)
    .map(([id, value]) => {
      const samples = snapshot.metricSamples?.[id];
      const spread = samples && samples.length > 1 ? Math.max(...samples) - Math.min(...samples) : undefined;
      return {
        id,
        value: id === 'cls' ? Math.round(value * 1000) / 1000 : Math.round(value),
        rating: rate(id, value),
        ...(spread !== undefined ? { spread: id === 'cls' ? Math.round(spread * 1000) / 1000 : Math.round(spread) } : {}),
      };
    });
}

function buildContext(snapshot: PageSnapshot, derived: Derived, findings: Finding[]): ReportContext {
  const resources = snapshot.resources;
  const byType: ReportContext['byType'] = {};
  for (const r of resources) {
    const entry = byType[r.type] ?? { requests: 0, transferSize: 0 };
    entry.requests += 1;
    entry.transferSize += bytesOf(r);
    byType[r.type as ResourceType] = entry;
  }
  const scripts = resources.filter((r) => r.type === 'script');
  const unused = scripts.filter((r) => r.unusedBytes !== undefined);
  const findingsByResource = new Map<string, string[]>();
  for (const f of findings) for (const id of f.resources ?? []) findingsByResource.set(id, [...(findingsByResource.get(id) ?? []), f.id]);

  const page = snapshot.finalUrl ?? snapshot.url;
  const waterfall: WaterfallRow[] = resources.slice(0, MAX_WATERFALL_ROWS).map((r) => ({
    id: r.id,
    url: r.url,
    label: displayUrl(r.url, page, 70),
    type: r.type,
    start: Math.round(r.startTime),
    ...(r.responseStart !== undefined ? { responseStart: Math.round(r.responseStart) } : {}),
    end: Math.round(r.endTime),
    ...(r.transferSize !== undefined ? { transferSize: r.transferSize } : {}),
    ...(r.thirdParty ? { thirdParty: true } : {}),
    ...(r.renderBlocking && r.renderBlocking !== 'no' ? { renderBlocking: r.renderBlocking } : {}),
    ...(r === derived.lcpResource ? { isLcp: true } : {}),
    ...(findingsByResource.has(r.id) ? { findings: findingsByResource.get(r.id)! } : {}),
  }));

  return {
    requests: resources.length,
    transferSize: sum(resources.map(bytesOf)),
    byType,
    javascript: {
      scripts: scripts.length,
      transferSize: sum(scripts.map(bytesOf)),
      ...(unused.length ? { unusedBytes: sum(unused.map((r) => r.unusedBytes!)) } : {}),
      ...(derived.scriptTime.size ? { mainThreadMs: Math.round(sum([...derived.scriptTime.values()].map((t) => t.total))) } : {}),
    },
    thirdParty: summarizeThirdParties({ snapshot, derived }).slice(0, 15),
    waterfall,
    layoutShifts: (snapshot.layoutShifts ?? [])
      .filter((s) => !s.hadRecentInput)
      .sort((a, b) => b.value - a.value)
      .slice(0, 10)
      .map((s) => ({
        ...(s.time !== undefined ? { time: Math.round(s.time) } : {}),
        value: Math.round(s.value * 1000) / 1000,
        selectors: s.sources.map((x) => x.selector ?? x.tag ?? '?'),
      })),
  };
}
