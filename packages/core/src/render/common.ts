// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

import { labels, metricShort, sourceLabel, tr } from '../i18n.js';
import type { AutopsyReport, Lang, MetricId, RankedFinding } from '../types.js';
import { formatMetric, formatPercent } from '../util.js';

const SAVINGS_ORDER: MetricId[] = ['lcp', 'fcp', 'tbt', 'cls', 'inp', 'ttfb', 'load'];

/** "~2.1 s LCP, 450 ms FCP" */
export function savingsText(f: RankedFinding, lang: Lang): string {
  const parts = SAVINGS_ORDER.filter((m) => (f.savings[m] ?? 0) > 0).map((m) => {
    const v = f.savings[m]!;
    return m === 'cls' ? `−${formatMetric('cls', v, lang)} CLS` : `~${formatMetric(m, v, lang)} ${metricShort(m)}`;
  });
  return parts.join(', ');
}

export function confidenceText(confidence: number, lang: Lang): string {
  return `${labels(lang).confidence} ${formatPercent(confidence)}`;
}

/** "Mobile · Slow 4G (150 ms RTT, 1.6 Mbps) · CPU 4× · 3 runs (median)" */
export function conditionsText(report: AutopsyReport, lang: Lang): string {
  const env = report.page.environment;
  const parts: string[] = [];
  if (env?.device) parts.push(env.device === 'mobile' ? tr(lang, 'Mobile', 'Móvil') : tr(lang, 'Desktop', 'Escritorio'));
  if (env?.viewport) parts.push(`${env.viewport.width}×${env.viewport.height} @${env.viewport.deviceScaleFactor}x`);
  if (env?.network) {
    const mbps = env.network.downloadKbps / 1000;
    parts.push(`${env.network.name} (${env.network.latencyMs} ms RTT, ${mbps >= 10 ? Math.round(mbps) : mbps.toFixed(1)} Mbps)`);
  }
  if (env?.cpuSlowdown && env.cpuSlowdown > 1) parts.push(`CPU ${env.cpuSlowdown}×`);
  if (report.page.runs && report.page.runs > 1) parts.push(`${report.page.runs} ${labels(lang).runs}`);
  return parts.join(' · ');
}

export function sourceText(report: AutopsyReport, lang: Lang): string {
  return sourceLabel(report.page.source, lang);
}

export function allRanked(report: AutopsyReport): RankedFinding[] {
  return [...(report.bottleneck ? [report.bottleneck] : []), ...report.secondary, ...report.others];
}
