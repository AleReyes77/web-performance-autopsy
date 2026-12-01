// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Derived facts shared by every analyzer: the document request, the LCP resource, the phases of each
 * metric, initiator chains, bandwidth usage and main-thread time per script. Computed once per snapshot.
 */
import type { LayoutShift, LongTask, MetricId, PageSnapshot, PhaseId, Resource } from './types.js';
import { bytesOf, median, overlap, siteOf, sum } from './util.js';

export interface PhaseSpan {
  id: PhaseId;
  start: number;
  end: number;
}

export interface Derived {
  pageSite: string;
  document?: Resource;
  byId: Map<string, Resource>;
  ttfb?: number;
  fcp?: number;
  lcp?: number;
  cls?: number;
  tbt?: number;
  load?: number;
  lcpResource?: Resource;
  /** Phases per metric, in time order; they add up to the metric value. */
  phases: Partial<Record<MetricId, PhaseSpan[]>>;
  /** Resources that blocked (or probably blocked) the first render. */
  renderBlocking: Resource[];
  /** Layout shifts of the session window that defines CLS. */
  clsWindow: LayoutShift[];
  /** Long tasks after FCP (the ones that count for TBT). */
  blockingTasks: LongTask[];
  /** Main-thread milliseconds attributed to each script URL. */
  scriptTime: Map<string, { total: number; blocking: number }>;
  /** Estimated download speed of the page in bytes per millisecond. */
  bytesPerMs: number;
  /** Initiator chain from the document to `resource` (inclusive), oldest first. */
  chainOf(resource: Resource): Resource[];
  /** Bytes of other requests downloaded during [start, end]. */
  bytesDuring(start: number, end: number, exclude?: ReadonlySet<string>): { bytes: number; top: { resource: Resource; bytes: number }[] };
  /** Milliseconds a transfer of `bytes` takes at the speed observed for `resource` (or the page). */
  msForBytes(bytes: number, resource?: Resource): number;
}

const LONG_TASK_THRESHOLD = 50;

export function derive(snapshot: PageSnapshot): Derived {
  const resources = snapshot.resources;
  const byId = new Map(resources.map((r) => [r.id, r]));
  const byUrl = new Map<string, Resource>();
  for (const r of resources) if (!byUrl.has(r.url)) byUrl.set(r.url, r);

  const document =
    resources.find((r) => r.type === 'document' && (r.url === snapshot.finalUrl || r.url === snapshot.url) && !isRedirect(r)) ??
    resources.find((r) => r.type === 'document' && !isRedirect(r)) ??
    resources.find((r) => r.type === 'document');
  const pageSite = siteOf(snapshot.finalUrl ?? document?.url ?? snapshot.url);

  const m = snapshot.metrics;
  const ttfb = m.ttfb ?? document?.responseStart;
  const fcp = m.fcp;
  const lcp = m.lcp;
  const load = m.load;

  // LCP resource: explicit id, else URL match.
  let lcpResource: Resource | undefined;
  const el = snapshot.lcpElement;
  if (el?.resourceId) lcpResource = byId.get(el.resourceId);
  if (!lcpResource && el?.url) lcpResource = byUrl.get(el.url);

  const phases: Partial<Record<MetricId, PhaseSpan[]>> = {};
  if (lcp !== undefined && ttfb !== undefined) {
    const t = Math.min(ttfb, lcp);
    if (lcpResource && lcpResource.endTime <= lcp + 1) {
      const loadStart = Math.min(lcp, Math.max(t, lcpResource.startTime));
      const loadEnd = Math.min(lcp, Math.max(loadStart, lcpResource.endTime));
      phases.lcp = [
        { id: 'lcp.ttfb', start: 0, end: t },
        { id: 'lcp.loadDelay', start: t, end: loadStart },
        { id: 'lcp.loadDuration', start: loadStart, end: loadEnd },
        { id: 'lcp.renderDelay', start: loadEnd, end: lcp },
      ];
    } else {
      phases.lcp = [
        { id: 'lcp.ttfb', start: 0, end: t },
        { id: 'lcp.renderDelay', start: t, end: lcp },
      ];
    }
  }
  if (fcp !== undefined && ttfb !== undefined) {
    const t = Math.min(ttfb, fcp);
    phases.fcp = [
      { id: 'fcp.ttfb', start: 0, end: t },
      { id: 'fcp.renderBlocking', start: t, end: fcp },
    ];
  }

  // Main thread: TBT counts the part of each long task beyond 50 ms, after FCP.
  const tasks = snapshot.longTasks ?? [];
  const blockingTasks = tasks.filter((task) => task.duration > LONG_TASK_THRESHOLD && (fcp === undefined || task.start + task.duration > fcp));
  const tbt =
    m.tbt ?? (snapshot.hasMainThreadData ? sum(blockingTasks.map((task) => task.duration - LONG_TASK_THRESHOLD)) : undefined);
  if (tbt !== undefined && blockingTasks.length) {
    const start = Math.min(...blockingTasks.map((task) => task.start));
    const end = Math.max(...blockingTasks.map((task) => task.start + task.duration));
    phases.tbt = [{ id: 'tbt.mainThread', start, end }];
  }

  const scriptTime = new Map<string, { total: number; blocking: number }>();
  for (const task of tasks) {
    const attributed = sum(task.attribution.map((a) => a.duration));
    const blocking = Math.max(0, task.duration - LONG_TASK_THRESHOLD);
    for (const a of task.attribution) {
      if (!a.url) continue;
      const entry = scriptTime.get(a.url) ?? { total: 0, blocking: 0 };
      entry.total += a.duration;
      entry.blocking += attributed > 0 ? (blocking * a.duration) / attributed : 0;
      scriptTime.set(a.url, entry);
    }
  }

  // CLS: largest session window (gap < 1 s, window ≤ 5 s), ignoring shifts right after input.
  const shifts = (snapshot.layoutShifts ?? []).filter((s) => !s.hadRecentInput);
  const clsWindow = largestSessionWindow(shifts);
  // An observed page without shifts has CLS 0; without layout-shift data (HAR) CLS is unknown.
  const cls = m.cls ?? (snapshot.layoutShifts !== undefined ? sum(clsWindow.map((s) => s.value)) : undefined);
  if (cls !== undefined && clsWindow.length) {
    const times = clsWindow.map((s) => s.time ?? 0);
    phases.cls = [{ id: 'cls.shifts', start: Math.min(...times), end: Math.max(...times) }];
  }

  if (load !== undefined) phases.load = [{ id: 'load.network', start: 0, end: load }];

  const renderBlocking = resources.filter(
    (r) =>
      (r.renderBlocking === 'yes' || r.renderBlocking === 'probable') &&
      r.type !== 'document' &&
      (fcp === undefined || r.startTime < fcp),
  );

  // Page download speed: median of the observed throughput of sizeable downloads, else the network profile.
  const speeds = resources
    .filter((r) => bytesOf(r) > 20_000 && r.responseStart !== undefined && r.endTime - r.responseStart > 20 && !r.fromCache)
    .map((r) => bytesOf(r) / (r.endTime - r.responseStart!));
  const profile = snapshot.environment?.network?.downloadKbps;
  const bytesPerMs = speeds.length ? median(speeds) : profile ? profile / 8 : 500; // 500 B/ms ≈ 4 Mbps

  const apis = resources.filter((r) => r.type === 'fetch' || r.type === 'xhr');
  function parentOf(r: Resource): Resource | undefined {
    const init = r.initiator;
    const explicit = init?.resourceId ? byId.get(init.resourceId) : init?.url ? byUrl.get(init.url) : undefined;
    if (init && init.type !== 'parser' && init.type !== 'preload' && init.type !== 'stylesheet') {
      // A request created by script right after an API response usually depends on it (its URL came in the response).
      const api = apis
        .filter((a) => a !== r && a.endTime <= r.startTime + 5 && r.startTime - a.endTime <= 150)
        .filter((a) => !explicit || explicit.type !== 'script' || a.initiator?.url === explicit.url)
        .sort((a, b) => b.endTime - a.endTime)[0];
      if (api) return api;
    }
    return explicit;
  }

  function chainOf(resource: Resource): Resource[] {
    const chain: Resource[] = [resource];
    const seen = new Set([resource.id]);
    let current = resource;
    while (chain.length < 12) {
      const parent = parentOf(current);
      if (!parent || seen.has(parent.id) || parent.startTime > current.startTime) break;
      chain.unshift(parent);
      seen.add(parent.id);
      current = parent;
    }
    return chain;
  }

  function bytesDuring(start: number, end: number, exclude: ReadonlySet<string> = new Set()) {
    const top: { resource: Resource; bytes: number }[] = [];
    let bytes = 0;
    for (const r of resources) {
      if (exclude.has(r.id) || r.fromCache) continue;
      const total = bytesOf(r);
      if (total <= 0) continue;
      const dlStart = r.responseStart ?? r.startTime;
      const dlEnd = Math.max(dlStart, r.endTime);
      const span = dlEnd - dlStart;
      const share = span <= 0 ? (dlStart >= start && dlStart <= end ? 1 : 0) : overlap(dlStart, dlEnd, start, end) / span;
      if (share <= 0) continue;
      const b = total * share;
      bytes += b;
      top.push({ resource: r, bytes: b });
    }
    top.sort((a, b) => b.bytes - a.bytes);
    return { bytes, top };
  }

  function msForBytes(bytes: number, resource?: Resource): number {
    if (resource && resource.responseStart !== undefined) {
      const span = resource.endTime - resource.responseStart;
      const size = bytesOf(resource);
      if (span > 20 && size > 10_000) return (bytes * span) / size;
    }
    return bytes / bytesPerMs;
  }

  return {
    pageSite,
    document,
    byId,
    ttfb,
    fcp,
    lcp,
    cls,
    tbt,
    load,
    lcpResource,
    phases,
    renderBlocking,
    clsWindow,
    blockingTasks,
    scriptTime,
    bytesPerMs,
    chainOf,
    bytesDuring,
    msForBytes,
  };
}

function isRedirect(r: Resource): boolean {
  return r.status !== undefined && r.status >= 300 && r.status < 400;
}

export function largestSessionWindow(shifts: readonly LayoutShift[]): LayoutShift[] {
  const timed = shifts.every((s) => s.time !== undefined);
  if (!timed) return [...shifts]; // without times every shift counts (e.g. Lighthouse lists the CLS window already)
  const sorted = [...shifts].sort((a, b) => a.time! - b.time!);
  let best: LayoutShift[] = [];
  let bestValue = 0;
  let current: LayoutShift[] = [];
  let currentValue = 0;
  for (const shift of sorted) {
    const first = current[0];
    const last = current[current.length - 1];
    if (first && last && (shift.time! - last.time! >= 1000 || shift.time! - first.time! >= 5000)) {
      current = [];
      currentValue = 0;
    }
    current.push(shift);
    currentValue += shift.value;
    if (currentValue > bestValue) {
      bestValue = currentValue;
      best = [...current];
    }
  }
  return best;
}
