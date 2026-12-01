// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Markdown report: for pull requests, issues and wikis. */
import type { Comparison } from '../compare.js';
import { labels, metricShort, ratingLabel, tr, typeLabel } from '../i18n.js';
import type { AutopsyReport, Lang, RankedFinding, ResourceType } from '../types.js';
import { formatBytes, formatMetric, formatMs, formatPercent } from '../util.js';
import { conditionsText, confidenceText, savingsText, sourceText } from './common.js';

/** Escapes text so page-controlled strings cannot inject Markdown/HTML. */
export function md(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+!|<>~]/g, (ch) => `\\${ch}`).replace(/\r?\n/g, ' ');
}

export function toMarkdown(report: AutopsyReport): string {
  const lang = report.lang;
  const l = labels(lang);
  const out: string[] = [];
  out.push(`# ${l.title}`, '');
  out.push(`**${l.page}:** ${md(report.page.finalUrl ?? report.page.url)}  `);
  out.push(`**${l.source}:** ${md(sourceText(report, lang))}  `);
  const cond = conditionsText(report, lang);
  if (cond) out.push(`**${l.environment}:** ${md(cond)}  `);
  out.push('', `> ${md(report.headline)}`, '');

  out.push(`## ${l.metrics}`, '', `| | | |`, `|---|---|---|`);
  for (const m of report.metrics) out.push(`| ${metricShort(m.id)} | ${formatMetric(m.id, m.value, lang)} | ${ratingLabel(m.rating, lang)} |`);
  if (report.fieldMetrics?.length) {
    out.push('', `**${l.fieldData}:** ${report.fieldMetrics.map((f) => `${metricShort(f.id)} ${formatMetric(f.id, f.p75, lang)}`).join(' · ')}`);
  }
  out.push('');

  const primary = report.breakdowns.find((b) => b.metric === report.primaryMetric) ?? report.breakdowns[0];
  if (primary) {
    out.push(`## ${l.whereTimeGoes} — ${metricShort(primary.metric)} ${formatMetric(primary.metric, primary.value, lang)}`, '');
    if (primary.explainedFraction < 1) out.push(`_${formatPercent(primary.explainedFraction)} ${l.explained}._`, '');
    out.push(`| ${tr(lang, 'Phase', 'Fase')} | ${tr(lang, 'Time', 'Tiempo')} | ${tr(lang, 'Caused by', 'Causado por')} |`, '|---|---|---|');
    for (const p of primary.phases) {
      const causes = p.attributions.filter((a) => a.ms > 0).map((a) => `${md(a.title)} (${formatMetric(primary.metric, a.ms, lang)})`);
      if (p.unexplained > 0 && p.attributions.length) causes.push(`_${l.unexplained}: ${formatMetric(primary.metric, p.unexplained, lang)}_`);
      out.push(`| ${p.label} | ${formatMetric(primary.metric, p.duration, lang)} | ${causes.join('<br>') || '—'} |`);
    }
    out.push('');
  }

  out.push(`## ${l.investigation}`, '');
  if (!report.bottleneck) out.push(l.noFindings, '');
  else {
    out.push(`### ${l.probableBottleneck}`, '', ...findingMd(report.bottleneck, lang, true), '');
  }
  if (report.secondary.length) {
    out.push(`### ${l.secondaryBottlenecks}`, '');
    for (const f of report.secondary) out.push(...findingMd(f, lang, false), '');
  }
  if (report.bottleneck) {
    out.push(`### ${l.suggestedInvestigation}`, '');
    for (const step of report.bottleneck.investigation) out.push(`- ${md(step)}`);
    out.push('');
  }
  if (report.others.length) {
    out.push(`### ${l.otherFindings}`, '');
    for (const f of report.others) out.push(`- ${md(f.title)}${savingsText(f, lang) ? ` — ${md(savingsText(f, lang))}` : ''}`);
    out.push('');
  }
  if (report.observations.length) {
    out.push(`### ${l.observations}`, '');
    for (const f of report.observations) out.push(`- ${md(f.title)}`);
    out.push('');
  }

  const ctx = report.context;
  out.push(`## ${tr(lang, 'Page weight', 'Peso de la página')}`, '');
  out.push(`${ctx.requests} ${l.requests}, ${formatBytes(ctx.transferSize, lang)} ${l.transferred}.`, '');
  out.push(`| ${tr(lang, 'Type', 'Tipo')} | ${tr(lang, 'Requests', 'Peticiones')} | ${l.bytes} |`, '|---|---|---|');
  for (const [type, v] of Object.entries(ctx.byType).sort((a, b) => b[1].transferSize - a[1].transferSize)) {
    out.push(`| ${typeLabel(type as ResourceType, lang)} | ${v.requests} | ${formatBytes(v.transferSize, lang)} |`);
  }
  out.push('');
  if (ctx.thirdParty.length) {
    out.push(`### ${l.thirdParties}`, '', `| ${l.site} | ${tr(lang, 'Requests', 'Peticiones')} | ${l.bytes} | ${l.mainThread} |`, '|---|---|---|---|');
    for (const t of ctx.thirdParty.slice(0, 10)) {
      out.push(`| ${md(t.entity ? `${t.entity} (${t.site})` : t.site)} | ${t.requests} | ${formatBytes(t.transferSize, lang)} | ${formatMs(t.mainThreadMs, lang)} |`);
    }
    out.push('');
  }
  if (report.warnings.length) {
    out.push(`## ${l.warnings}`, '');
    for (const w of report.warnings) out.push(`- ${md(w)}`);
    out.push('');
  }
  out.push('---', `_${l.generatedBy} ${report.tool.version}._`, '');
  return out.join('\n');
}

function findingMd(f: RankedFinding, lang: Lang, full: boolean): string[] {
  const l = labels(lang);
  const out = [`**${md(f.title)}**  `];
  const meta = [savingsText(f, lang) ? `${l.estimatedSaving}: ${savingsText(f, lang)}` : '', confidenceText(f.confidence, lang)].filter(Boolean).join(' · ');
  out.push(`_${md(meta)}_`, '', md(f.explanation));
  if (full && f.evidence.length) {
    out.push('', `**${l.evidence}:**`, '');
    for (const e of f.evidence) out.push(`- ${md(e.label)}: ${md(e.value)}`);
  }
  return out;
}

export function comparisonToMarkdown(c: Comparison): string {
  const lang = c.lang;
  const out: string[] = [`# ${tr(lang, 'Before / after', 'Antes / después')}`, '', `> ${md(c.summary)}`, ''];
  out.push(`| | ${tr(lang, 'Before', 'Antes')} | ${tr(lang, 'After', 'Después')} | Δ | ${tr(lang, 'Verdict', 'Veredicto')} |`, '|---|---|---|---|---|');
  for (const m of c.metrics) {
    const f = (v?: number) => (v === undefined ? '—' : formatMetric(m.id, v, lang));
    const delta = m.delta === undefined ? '—' : `${m.delta > 0 ? '+' : ''}${formatMetric(m.id, m.delta, lang)}`;
    out.push(`| ${metricShort(m.id)} | ${f(m.before)} | ${f(m.after)} | ${delta} | ${verdictLabel(m.verdict, lang)} |`);
  }
  out.push('');
  if (c.predictions.length) {
    out.push(`## ${tr(lang, 'Prediction check', 'Verificación de la predicción')}`, '');
    for (const p of c.predictions) {
      out.push(`- ${metricShort(p.metric)}: ${tr(lang, 'predicted', 'previsto')} ${formatMetric(p.metric, p.predicted, lang)}, ${tr(lang, 'measured', 'medido')} ${formatMetric(p.metric, p.measured, lang)} (${formatPercent(p.ratio)})`);
    }
    out.push('');
  }
  const list = (title: string, items: string[]) => (items.length ? [`## ${title}`, '', ...items.map((t) => `- ${md(t)}`), ''] : []);
  out.push(...list(tr(lang, 'Resolved causes', 'Causas resueltas'), c.resolved.map((f) => f.title)));
  out.push(...list(tr(lang, 'Still present', 'Todavía presentes'), c.persisting.map((f) => f.title)));
  out.push(...list(tr(lang, 'New causes', 'Causas nuevas'), c.introduced.map((f) => f.title)));
  return out.join('\n');
}

export function verdictLabel(v: string, lang: Lang): string {
  switch (v) {
    case 'improved':
      return tr(lang, '✅ improved', '✅ mejoró');
    case 'regressed':
      return tr(lang, '❌ regressed', '❌ empeoró');
    case 'within-noise':
      return tr(lang, '≈ within noise', '≈ dentro del ruido');
    default:
      return tr(lang, 'not measured', 'sin medir');
  }
}
