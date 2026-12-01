// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * @web-performance-autopsy/core — public API.
 *
 *   const report = analyzeInput(JSON.parse(harOrLighthouseOrSnapshot), { lang: 'es' });
 *   console.log(toText(report));
 */
export { analyze, analyzeInput } from './analyze.js';
export { BUILT_IN_ANALYZERS, diagnoseShift, entityOf, imageWaste, libraryKey, summarizeThirdParties, taskTimeIn } from './analyzers/index.js';
export { checkBudget, parseBudget, type Budget, type BudgetResult } from './budget.js';
export { buildCausalModel, linkFindings, METRIC_SCALE, METRIC_WEIGHT, type CausalModel } from './causal.js';
export { compareReports, type Comparison, type MetricDelta, type PredictionCheck, type Verdict } from './compare.js';
export { derive, largestSessionWindow, type Derived, type PhaseSpan } from './derive.js';
export { categoryLabel, labels, metricName, metricShort, parseLang, phaseLabel, ratingLabel, tr } from './i18n.js';
export { importHar } from './importers/har.js';
export { importLighthouse } from './importers/lighthouse.js';
export { AutopsyInputError, detectFormat, inferType, LIMITS, normalizePriority, normalizeSnapshot, toSnapshot, type InputFormat } from './normalize.js';
export { esc, toHtml } from './render/html.js';
export { comparisonToMarkdown, md, toMarkdown, verdictLabel } from './render/markdown.js';
export { comparisonToText, pickRows, toText, wrap, type TextOptions } from './render/text.js';
export * from './types.js';
export { formatBytes, formatMetric, formatMs, rate, siteOf, THRESHOLDS } from './util.js';
export { VERSION } from './version.js';
