// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

import type { PhaseSpan } from '../derive.js';
import type { AnalyzerContext, Effect, MetricId, PhaseId, Resource } from '../types.js';
import { displayUrl, formatBytes, formatMs } from '../util.js';

export function phase(ctx: AnalyzerContext, id: PhaseId): PhaseSpan | undefined {
  const metric = id.split('.')[0] as MetricId;
  return ctx.derived.phases[metric]?.find((p) => p.id === id);
}

export function phaseDuration(ctx: AnalyzerContext, id: PhaseId): number {
  const span = phase(ctx, id);
  return span ? Math.max(0, span.end - span.start) : 0;
}

/** Builds an effect, bounded by the duration of the phase. Returns undefined when it would be ~0 or the phase is unknown. */
export function effect(ctx: AnalyzerContext, id: PhaseId, estimate: number, mechanism: string, min = 1): Effect | undefined {
  const span = phase(ctx, id);
  if (!span) return undefined;
  const bounded = id === 'cls.shifts' ? estimate : Math.min(estimate, Math.max(0, span.end - span.start));
  if (!(bounded >= (id === 'cls.shifts' ? 0.001 : min))) return undefined;
  return { metric: id.split('.')[0] as MetricId, phase: id, estimate: round(bounded, id === 'cls.shifts' ? 3 : 0), mechanism };
}

export function effects(...list: (Effect | undefined)[]): Effect[] {
  return list.filter((e): e is Effect => e !== undefined);
}

export function round(value: number, digits = 0): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function name(ctx: AnalyzerContext, resource: Resource, max = 60): string {
  return displayUrl(resource.url, ctx.snapshot.finalUrl ?? ctx.snapshot.url, max);
}

export function ms(ctx: AnalyzerContext, value: number): string {
  return formatMs(value, ctx.lang);
}

export function bytes(ctx: AnalyzerContext, value: number): string {
  return formatBytes(value, ctx.lang);
}

/** '12.3 s → 14.0 s' style window of a request. */
export function when(ctx: AnalyzerContext, resource: Resource): string {
  return `${formatMs(resource.startTime, ctx.lang)} → ${formatMs(resource.endTime, ctx.lang)}`;
}

/**
 * Stable key for finding ids: host + path of the URL (no query), so the same cause keeps its id across
 * runs and `perf-autopsy compare` can tell whether it was fixed. Request ids change on every run.
 */
export function keyOf(resource: Resource): string {
  try {
    const u = new URL(resource.url);
    if (u.protocol === 'data:') return `data:${resource.id}`;
    return u.host + u.pathname;
  } catch {
    return resource.id;
  }
}

/** True when the resource finished before the load event (only those can delay it). */
export function beforeLoad(ctx: AnalyzerContext, resource: Resource): boolean {
  return ctx.derived.load === undefined || resource.endTime <= ctx.derived.load + 1;
}

/**
 * Counterfactual saving on a phase that waits for the render-blocking resources: the phase ends when
 * the last of them arrives, so making some of them end earlier (`newEnds`, by resource id) only helps
 * if they were the last ones. Use `-Infinity` for a resource that would stop blocking altogether.
 */
export function gateSaving(ctx: AnalyzerContext, id: PhaseId, newEnds: ReadonlyMap<string, number>): number {
  const span = phase(ctx, id);
  const all = ctx.derived.renderBlocking;
  if (!span || !all.length) return 0;
  const clampT = (t: number) => Math.min(span.end, Math.max(span.start, t));
  const before = clampT(Math.max(...all.map((r) => r.endTime)));
  const after = clampT(Math.max(...all.map((r) => newEnds.get(r.id) ?? r.endTime)));
  return Math.max(0, before - after);
}
