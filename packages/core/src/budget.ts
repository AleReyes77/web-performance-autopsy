// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Performance budgets for CI: fail the build when a metric goes over its limit. */
import type { AutopsyReport, MetricId } from './types.js';

export type Budget = Partial<Record<MetricId, number>>;

export interface BudgetResult {
  passed: boolean;
  results: { metric: MetricId; limit: number; value?: number; passed: boolean }[];
}

const METRICS = new Set<MetricId>(['lcp', 'fcp', 'cls', 'tbt', 'inp', 'ttfb', 'load']);

/** Parses `lcp=2500,cls=0.1`, `lcp<=2500 tbt<=300` or a JSON object such as `{"lcp":2500}`. */
export function parseBudget(text: string): Budget {
  const trimmed = text.trim();
  const budget: Budget = {};
  if (trimmed.startsWith('{')) {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== 'object' || parsed === null) throw new Error('Budget JSON must be an object.');
    for (const [key, value] of Object.entries(parsed)) add(budget, key, value);
    return budget;
  }
  for (const part of trimmed.split(/[,\s]+/).filter(Boolean)) {
    const match = /^([a-z]+)\s*(?:<=|=|:|<)\s*([\d.]+)$/i.exec(part);
    if (!match) throw new Error(`Invalid budget entry "${part}". Use metric=value, e.g. lcp=2500,cls=0.1`);
    add(budget, match[1]!, Number(match[2]));
  }
  return budget;
}

function add(budget: Budget, key: string, value: unknown): void {
  const metric = key.toLowerCase() as MetricId;
  if (!METRICS.has(metric)) throw new Error(`Unknown budget metric "${key}". Use: ${[...METRICS].join(', ')}.`);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`Budget for ${key} must be a positive number.`);
  budget[metric] = value;
}

export function checkBudget(report: AutopsyReport, budget: Budget): BudgetResult {
  const results = (Object.entries(budget) as [MetricId, number][]).map(([metric, limit]) => {
    const value = report.metrics.find((m) => m.id === metric)?.value;
    // A metric that could not be measured does not pass silently.
    return { metric, limit, ...(value !== undefined ? { value } : {}), passed: value !== undefined && value <= limit };
  });
  return { passed: results.every((r) => r.passed), results };
}
