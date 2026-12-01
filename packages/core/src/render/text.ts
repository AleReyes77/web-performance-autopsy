// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Terminal report: the investigation first, then the evidence (phases, waterfall). */
import type { Comparison } from '../compare.js';
import { labels, metricShort, ratingLabel, tr } from '../i18n.js';
import { verdictLabel } from './markdown.js';
import type { AutopsyReport, Lang, MetricBreakdown, RankedFinding, Rating, WaterfallRow } from '../types.js';
import { formatBytes, formatMetric, formatMs, formatPercent, truncate } from '../util.js';
import { conditionsText, confidenceText, savingsText, sourceText } from './common.js';

export interface TextOptions {
  color?: boolean;
  width?: number;
  /** Rows of the ASCII waterfall (0 hides it). */
  waterfallRows?: number;
  /** Show evidence and investigation for secondary findings too. */
  verbose?: boolean;
}

const ANSI = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', yellow: '\x1b[33m', green: '\x1b[32m', cyan: '\x1b[36m', magenta: '\x1b[35m' };

export function toText(report: AutopsyReport, options: TextOptions = {}): string {
  const lang = report.lang;
  const l = labels(lang);
  const width = Math.max(60, Math.min(140, options.width ?? 100));
  const c = (code: keyof typeof ANSI, text: string) => (options.color ? `${ANSI[code]}${text}${ANSI.reset}` : text);
  const rated = (rating: Rating | undefined, text: string) =>
    c(rating === 'good' ? 'green' : rating === 'poor' ? 'red' : rating ? 'yellow' : 'reset', text);
  const out: string[] = [];

  out.push(c('bold', `${l.title} — ${report.page.finalUrl ?? report.page.url}`));
  const cond = conditionsText(report, lang);
  out.push(c('dim', `${l.source}: ${sourceText(report, lang)}${cond ? ` · ${cond}` : ''}`));
  out.push('');
  out.push(c('bold', report.headline));
  out.push('');

  // Metrics
  out.push(c('bold', l.metrics));
  for (const m of report.metrics) {
    const value = formatMetric(m.id, m.value, lang) + (m.spread ? ` ±${formatMetric(m.id, m.spread / 2, lang)}` : '');
    out.push(`  ${metricShort(m.id).padEnd(5)} ${value.padEnd(16)} ${rated(m.rating, ratingLabel(m.rating, lang))}`);
  }
  if (report.fieldMetrics?.length) {
    out.push(c('dim', `  ${l.fieldData}: ${report.fieldMetrics.map((f) => `${metricShort(f.id)} ${formatMetric(f.id, f.p75, lang)}`).join(' · ')}`));
  }
  out.push('');

  // Where the time goes
  const primary = report.breakdowns.find((b) => b.metric === report.primaryMetric) ?? report.breakdowns[0];
  if (primary) out.push(...breakdownText(primary, lang, c, width), '');

  // Investigation
  out.push(c('bold', l.investigation.toUpperCase()));
  out.push('');
  if (!report.bottleneck) {
    out.push(`  ${l.noFindings}`, '');
  } else {
    out.push(c('bold', l.probableBottleneck));
    out.push(...findingText(report.bottleneck, lang, c, width, true));
    out.push('');
  }
  if (report.secondary.length) {
    out.push(c('bold', l.secondaryBottlenecks));
    for (const f of report.secondary) {
      if (options.verbose) out.push(...findingText(f, lang, c, width, true), '');
      else out.push(...bullet(`${f.title}${savingsText(f, lang) ? c('dim', ` — ${savingsText(f, lang)}`) : ''}`, width, '  • '));
    }
    out.push('');
  }
  if (report.bottleneck) {
    out.push(c('bold', l.suggestedInvestigation));
    for (const step of report.bottleneck.investigation) out.push(...bullet(step, width, '  • '));
    out.push('');
  }
  if (report.others.length) {
    out.push(c('bold', l.otherFindings));
    for (const f of report.others) out.push(...bullet(`${f.title}${savingsText(f, lang) ? c('dim', ` — ${savingsText(f, lang)}`) : ''}`, width, '  • '));
    out.push('');
  }
  if (report.observations.length) {
    out.push(c('bold', l.observations));
    for (const f of report.observations) out.push(...bullet(f.title, width, '  • '));
    out.push('');
  }

  // Waterfall
  const rows = options.waterfallRows ?? 20;
  if (rows > 0 && report.context.waterfall.length) {
    out.push(...waterfallText(report, rows, width, c), '');
  }

  if (report.warnings.length) {
    out.push(c('bold', l.warnings));
    for (const w of report.warnings) out.push(...bullet(w, width, '  ! '));
    out.push('');
  }
  return out.join('\n');
}

type Colorizer = (code: keyof typeof ANSI, text: string) => string;

function findingText(f: RankedFinding, lang: Lang, c: Colorizer, width: number, full: boolean): string[] {
  const l = labels(lang);
  const out: string[] = [];
  out.push(`  ${c('bold', f.title)}`);
  const meta = [savingsText(f, lang) ? `${l.estimatedSaving}: ${savingsText(f, lang)}` : '', confidenceText(f.confidence, lang)].filter(Boolean).join(' · ');
  out.push(c('dim', `  ${meta}`));
  out.push(...wrap(f.explanation, width - 4).map((line) => `  ${line}`));
  if (full && f.evidence.length) {
    out.push(`  ${c('cyan', l.evidence)}:`);
    for (const e of f.evidence.slice(0, 8)) out.push(...bullet(`${e.label}: ${e.value}`, width, '    • '));
  }
  return out;
}

function breakdownText(b: MetricBreakdown, lang: Lang, c: Colorizer, width: number): string[] {
  const l = labels(lang);
  const out: string[] = [];
  const explained = b.explainedFraction < 1 ? ` (${formatPercent(b.explainedFraction)} ${l.explained})` : '';
  out.push(c('bold', `${l.whereTimeGoes} — ${metricShort(b.metric)} ${formatMetric(b.metric, b.value, lang)}${explained}`));
  const total = b.metric === 'cls' ? b.value : b.phases.reduce((s, p) => s + p.duration, 0) || 1;
  const barWidth = 24;
  for (const p of b.phases) {
    const len = Math.max(p.duration > 0 ? 1 : 0, Math.round((p.duration / total) * barWidth));
    const bar = '█'.repeat(len).padEnd(barWidth, '·');
    const value = formatMetric(b.metric, p.duration, lang);
    out.push(`  ${c('magenta', bar)} ${p.label.padEnd(32)} ${value.padStart(8)}`);
    for (const a of p.attributions.slice(0, 3)) {
      if (a.ms <= 0) continue;
      out.push(...bullet(`${truncate(a.title, width - 30)} (${formatMetric(b.metric, a.ms, lang)})`, width, `  ${' '.repeat(barWidth)} ← `));
    }
    if (p.unexplained > 0 && p.attributions.length) {
      out.push(c('dim', `  ${' '.repeat(barWidth)}   ${l.unexplained}: ${formatMetric(b.metric, p.unexplained, lang)}`));
    }
  }
  return out;
}

function waterfallText(report: AutopsyReport, maxRows: number, width: number, c: Colorizer): string[] {
  const l = labels(report.lang);
  const rows = pickRows(report.context.waterfall, maxRows);
  const end = Math.max(...report.context.waterfall.map((r) => r.end), ...report.metrics.filter((m) => m.id !== 'cls').map((m) => m.value), 1);
  const labelWidth = Math.min(34, Math.max(16, Math.floor(width * 0.3)));
  const chart = Math.max(20, width - labelWidth - 14);
  const x = (t: number) => Math.min(chart - 1, Math.max(0, Math.round((t / end) * (chart - 1))));
  const out: string[] = [c('bold', `${l.waterfall} (${rows.length}/${report.context.waterfall.length} ${l.requests})`)];
  const axis = Array.from({ length: chart }, () => ' ');
  const ticks = 4;
  const header: string[] = [];
  for (let i = 0; i <= ticks; i++) {
    const t = (end * i) / ticks;
    const pos = x(t);
    axis[pos] = '|';
    header.push(`${formatMs(t, report.lang)}@${pos}`);
  }
  let headerLine = ' '.repeat(chart + 10);
  for (const h of header) {
    const [text, pos] = h.split('@') as [string, string];
    const p = Math.min(Number(pos), chart + 10 - text.length);
    headerLine = headerLine.slice(0, p) + text + headerLine.slice(p + text.length);
  }
  out.push(`  ${' '.repeat(labelWidth)} ${headerLine.trimEnd()}`);
  const markers = Array.from({ length: chart }, () => ' ');
  for (const m of report.metrics) {
    if (m.id === 'fcp' || m.id === 'lcp') markers[x(m.value)] = m.id === 'fcp' ? 'F' : 'L';
  }
  for (const r of rows) {
    const line = Array.from({ length: chart }, () => ' ');
    const s = x(r.start);
    const rs = x(r.responseStart ?? r.start);
    const e = Math.max(x(r.end), s);
    for (let i = s; i <= e; i++) line[i] = i < rs ? '░' : '█';
    let label = r.label;
    if (r.isLcp) label = `★ ${label}`;
    else if (r.renderBlocking) label = `⛔ ${label}`;
    const tag = r.isLcp ? c('magenta', 'LCP') : r.thirdParty ? c('dim', '3P') : '';
    const bar = line.join('');
    const colored = r.isLcp ? c('magenta', bar) : r.renderBlocking ? c('red', bar) : r.thirdParty ? c('dim', bar) : bar;
    out.push(`  ${truncate(label, labelWidth).padEnd(labelWidth)} ${colored} ${formatBytes(r.transferSize ?? 0, report.lang).padStart(7)} ${tag}`.trimEnd());
  }
  out.push(`  ${' '.repeat(labelWidth)} ${c('cyan', markers.join('').trimEnd())}`);
  out.push(c('dim', `  ${' '.repeat(labelWidth)} ░ ${report.lang === 'es' ? 'espera' : 'waiting'}  █ ${report.lang === 'es' ? 'descarga' : 'download'}  F = FCP  L = LCP  ★ LCP  ⛔ ${l.blocking.toLowerCase()}`));
  return out;
}

/** Keeps the rows that matter (LCP, blocking, with findings, biggest) when the waterfall is long. */
export function pickRows(rows: WaterfallRow[], max: number): WaterfallRow[] {
  if (rows.length <= max) return rows;
  const important = new Set(rows.filter((r) => r.isLcp || r.renderBlocking || r.findings?.length || r.type === 'document').map((r) => r.id));
  const rest = rows.filter((r) => !important.has(r.id)).sort((a, b) => (b.transferSize ?? 0) - (a.transferSize ?? 0));
  for (const r of rest) {
    if (important.size >= max) break;
    important.add(r.id);
  }
  return rows.filter((r) => important.has(r.id)).slice(0, max);
}

/** Terminal version of a before/after comparison. */
export function comparisonToText(cmp: Comparison, options: TextOptions = {}): string {
  const lang = cmp.lang;
  const width = Math.max(60, Math.min(140, options.width ?? 100));
  const c = (code: keyof typeof ANSI, text: string) => (options.color ? `${ANSI[code]}${text}${ANSI.reset}` : text);
  const out: string[] = [c('bold', tr(lang, 'Before / after', 'Antes / después')), ''];
  out.push(...wrap(cmp.summary, width).map((line) => c('bold', line)), '');
  out.push(`  ${''.padEnd(6)}${tr(lang, 'Before', 'Antes').padStart(10)}${tr(lang, 'After', 'Después').padStart(10)}${'Δ'.padStart(10)}  ${tr(lang, 'Verdict', 'Veredicto')}`);
  for (const m of cmp.metrics) {
    const f = (v?: number) => (v === undefined ? '—' : formatMetric(m.id, v, lang));
    const delta = m.delta === undefined ? '—' : `${m.delta > 0 ? '+' : ''}${formatMetric(m.id, m.delta, lang)}`;
    const verdict = verdictLabel(m.verdict, lang);
    const colored = m.verdict === 'improved' ? c('green', verdict) : m.verdict === 'regressed' ? c('red', verdict) : c('dim', verdict);
    out.push(`  ${metricShort(m.id).padEnd(6)}${f(m.before).padStart(10)}${f(m.after).padStart(10)}${delta.padStart(10)}  ${colored}`);
  }
  out.push('');
  if (cmp.predictions.length) {
    out.push(c('bold', tr(lang, 'Prediction check (resolved causes)', 'Verificación de la predicción (causas resueltas)')));
    for (const p of cmp.predictions) {
      out.push(`  ${metricShort(p.metric).padEnd(6)}${tr(lang, 'predicted', 'previsto')} ${formatMetric(p.metric, p.predicted, lang)} · ${tr(lang, 'measured', 'medido')} ${formatMetric(p.metric, p.measured, lang)} (${formatPercent(p.ratio)})`);
    }
    out.push('');
  }
  const list = (title: string, items: string[], code: keyof typeof ANSI) => {
    if (!items.length) return;
    out.push(c('bold', title));
    for (const item of items) out.push(...bullet(item, width, `  ${c(code, '•')} `));
    out.push('');
  };
  list(tr(lang, 'Resolved causes', 'Causas resueltas'), cmp.resolved.map((f) => f.title), 'green');
  list(tr(lang, 'Still present', 'Todavía presentes'), cmp.persisting.map((f) => f.title), 'yellow');
  list(tr(lang, 'New causes', 'Causas nuevas'), cmp.introduced.map((f) => f.title), 'red');
  return out.join('\n');
}

function bullet(text: string, width: number, prefix: string): string[] {
  const lines = wrap(text, width - prefix.length);
  return lines.map((line, i) => (i === 0 ? prefix : ' '.repeat(prefix.length)) + line);
}

export function wrap(text: string, width: number): string[] {
  // Never separate a number from its unit ("2.8 MB", "650 ms").
  const words = text.split(/\s+(?!(?:ms|s|KB|MB|B|px)\b)/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && visible(line).length + 1 + visible(word).length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

function visible(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}
