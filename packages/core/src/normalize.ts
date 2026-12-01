// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Input handling. Every file is untrusted: it is validated, bounded and normalized into a PageSnapshot
 * before any analyzer sees it. Unknown fields are dropped; numbers must be finite; lists are capped.
 */
import { importHar } from './importers/har.js';
import { importLighthouse } from './importers/lighthouse.js';
import type {
  ImageInfo,
  InitiatorType,
  LayoutShift,
  LcpElement,
  LongTask,
  MetricId,
  Metrics,
  PageSnapshot,
  RenderBlocking,
  Resource,
} from './types.js';
import { isFiniteNumber, siteOf } from './util.js';
import { INITIATORS, inferType, isDefined, isObject, normalizePriority, num, str } from './validate.js';

export { inferType, isObject, normalizePriority, num, str } from './validate.js';

export class AutopsyInputError extends Error {
  override name = 'AutopsyInputError';
}

export const LIMITS = { resources: 5000, longTasks: 5000, layoutShifts: 2000, images: 2000, urlLength: 4096, text: 500 };

export type InputFormat = 'snapshot' | 'har' | 'lighthouse' | 'report';

export function detectFormat(input: unknown): InputFormat | undefined {
  if (!isObject(input)) return undefined;
  if (isObject(input.tool) && input.tool.name === 'web-performance-autopsy') return 'report';
  if (input.schemaVersion === 1 && Array.isArray(input.resources)) return 'snapshot';
  if (isObject(input.log) && Array.isArray(input.log.entries)) return 'har';
  if (typeof input.lighthouseVersion === 'string' && isObject(input.audits)) return 'lighthouse';
  if (isObject(input.lighthouseResult)) return 'lighthouse';
  return undefined;
}

/** Converts any supported evidence (snapshot, HAR, Lighthouse/PageSpeed JSON) into a normalized snapshot. */
export function toSnapshot(input: unknown): PageSnapshot {
  switch (detectFormat(input)) {
    case 'snapshot':
      return normalizeSnapshot(input);
    case 'har':
      return normalizeSnapshot(importHar(input));
    case 'lighthouse':
      return normalizeSnapshot(importLighthouse(input));
    case 'report':
      throw new AutopsyInputError('This file is already an autopsy report. Analyze the snapshot, HAR or Lighthouse file it came from.');
    default:
      throw new AutopsyInputError('Unrecognized input. Expected an autopsy snapshot, a HAR file or a Lighthouse/PageSpeed JSON report.');
  }
}

export function normalizeSnapshot(input: unknown): PageSnapshot {
  if (!isObject(input)) throw new AutopsyInputError('Snapshot must be a JSON object.');
  const url = str(input.url, LIMITS.urlLength);
  if (!url) throw new AutopsyInputError('Snapshot has no page "url".');
  if (!Array.isArray(input.resources)) throw new AutopsyInputError('Snapshot has no "resources" list.');
  const warnings: string[] = Array.isArray(input.warnings) ? input.warnings.map((w) => str(w, LIMITS.text)).filter(isDefined).slice(0, 50) : [];
  if (input.resources.length > LIMITS.resources) warnings.push(`Only the first ${LIMITS.resources} requests were analyzed.`);

  const finalUrl = str(input.finalUrl, LIMITS.urlLength);
  const pageSite = siteOf(finalUrl ?? url);
  const seen = new Set<string>();
  const resources: Resource[] = [];
  input.resources.slice(0, LIMITS.resources).forEach((raw, index) => {
    const r = normalizeResource(raw, index, pageSite);
    if (!r) return;
    if (seen.has(r.id)) r.id = `${r.id}#${index}`;
    seen.add(r.id);
    resources.push(r);
  });
  resources.sort((a, b) => a.startTime - b.startTime);

  const source = input.source === 'har' || input.source === 'lighthouse' ? input.source : 'browser';
  const snapshot: PageSnapshot = {
    schemaVersion: 1,
    url,
    ...(finalUrl ? { finalUrl } : {}),
    ...(str(input.collectedAt, 64) ? { collectedAt: str(input.collectedAt, 64) } : {}),
    source,
    ...(isObject(input.environment) ? { environment: normalizeEnvironment(input.environment) } : {}),
    metrics: normalizeMetrics(input.metrics),
    resources,
    warnings,
  };
  const samples = normalizeSamples(input.metricSamples);
  if (samples) snapshot.metricSamples = samples;
  if (isFiniteNumber(input.runs) && input.runs >= 1) snapshot.runs = Math.min(100, Math.floor(input.runs));
  if (Array.isArray(input.fieldMetrics)) {
    snapshot.fieldMetrics = input.fieldMetrics
      .filter(isObject)
      .map((f) => ({ id: f.id as MetricId, p75: Number(f.p75), ...(str(f.category, 40) ? { category: str(f.category, 40)! } : {}) }))
      .filter((f) => METRIC_IDS.has(f.id) && Number.isFinite(f.p75))
      .slice(0, 10);
  }
  const lcpElement = normalizeLcp(input.lcpElement);
  if (lcpElement) snapshot.lcpElement = lcpElement;
  if (Array.isArray(input.longTasks)) snapshot.longTasks = input.longTasks.slice(0, LIMITS.longTasks).map(normalizeTask).filter(isDefined);
  if (Array.isArray(input.layoutShifts)) snapshot.layoutShifts = input.layoutShifts.slice(0, LIMITS.layoutShifts).map(normalizeShift).filter(isDefined);
  if (Array.isArray(input.images)) snapshot.images = input.images.slice(0, LIMITS.images).map(normalizeImage).filter(isDefined);
  if (isObject(input.dom)) {
    const nodes = num(input.dom.nodes);
    const depth = num(input.dom.depth);
    snapshot.dom = { ...(nodes !== undefined ? { nodes } : {}), ...(depth !== undefined ? { depth } : {}) };
  }
  snapshot.hasMainThreadData = input.hasMainThreadData === true || (snapshot.longTasks?.length ?? 0) > 0;
  return snapshot;
}

const METRIC_IDS = new Set<MetricId>(['lcp', 'fcp', 'cls', 'tbt', 'inp', 'ttfb', 'load']);

function normalizeMetrics(raw: unknown): Metrics {
  const m: Metrics = {};
  if (!isObject(raw)) return m;
  for (const key of ['ttfb', 'fcp', 'lcp', 'cls', 'tbt', 'inp', 'domContentLoaded', 'load'] as const) {
    const v = num(raw[key]);
    if (v !== undefined && v >= 0) m[key] = v;
  }
  return m;
}

function normalizeSamples(raw: unknown): PageSnapshot['metricSamples'] {
  if (!isObject(raw)) return undefined;
  const out: NonNullable<PageSnapshot['metricSamples']> = {};
  for (const id of METRIC_IDS) {
    const list = raw[id];
    if (Array.isArray(list)) out[id] = list.filter(isFiniteNumber).slice(0, 100);
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeEnvironment(raw: Record<string, unknown>): PageSnapshot['environment'] {
  const env: NonNullable<PageSnapshot['environment']> = {};
  const ua = str(raw.userAgent, 400);
  if (ua) env.userAgent = ua;
  const browser = str(raw.browser, 120);
  if (browser) env.browser = browser;
  if (raw.device === 'mobile' || raw.device === 'desktop') env.device = raw.device;
  if (isObject(raw.viewport)) {
    const width = num(raw.viewport.width);
    const height = num(raw.viewport.height);
    const dsf = num(raw.viewport.deviceScaleFactor);
    if (width && height) env.viewport = { width, height, deviceScaleFactor: dsf && dsf > 0 ? dsf : 1 };
  }
  if (isObject(raw.network)) {
    const latencyMs = num(raw.network.latencyMs);
    const downloadKbps = num(raw.network.downloadKbps);
    const uploadKbps = num(raw.network.uploadKbps);
    if (latencyMs !== undefined && downloadKbps !== undefined) {
      env.network = { name: str(raw.network.name, 60) ?? 'custom', latencyMs, downloadKbps, uploadKbps: uploadKbps ?? downloadKbps };
    }
  }
  const cpu = num(raw.cpuSlowdown);
  if (cpu && cpu >= 1) env.cpuSlowdown = cpu;
  if (Array.isArray(raw.notes)) env.notes = raw.notes.map((n) => str(n, LIMITS.text)).filter(isDefined).slice(0, 10);
  return env;
}

function normalizeResource(raw: unknown, index: number, pageSite: string): Resource | undefined {
  if (!isObject(raw)) return undefined;
  const url = str(raw.url, LIMITS.urlLength);
  const startTime = num(raw.startTime);
  if (!url || startTime === undefined) return undefined;
  const mimeType = str(raw.mimeType, 120);
  const endTime = Math.max(startTime, num(raw.endTime) ?? startTime);
  const r: Resource = {
    id: str(raw.id, 120) ?? `r${index + 1}`,
    url,
    type: inferType(raw.type, mimeType, url),
    startTime,
    endTime,
  };
  const method = str(raw.method, 16);
  if (method) r.method = method.toUpperCase();
  if (mimeType) r.mimeType = mimeType;
  const status = num(raw.status);
  if (status !== undefined) r.status = Math.round(status);
  const protocol = str(raw.protocol, 24);
  if (protocol) r.protocol = protocol;
  const priority = normalizePriority(raw.priority);
  if (priority) r.priority = priority;
  if (isObject(raw.initiator)) {
    const type = raw.initiator.type;
    r.initiator = { type: INITIATORS.has(type as InitiatorType) ? (type as InitiatorType) : 'other' };
    const iu = str(raw.initiator.url, LIMITS.urlLength);
    if (iu) r.initiator.url = iu;
    const ir = str(raw.initiator.resourceId, 120);
    if (ir) r.initiator.resourceId = ir;
  }
  const responseStart = num(raw.responseStart);
  if (responseStart !== undefined) r.responseStart = Math.min(endTime, Math.max(startTime, responseStart));
  if (isObject(raw.timing)) {
    const t: NonNullable<Resource['timing']> = {};
    for (const key of ['queueing', 'dns', 'connect', 'tls', 'wait', 'download'] as const) {
      const v = num(raw.timing[key]);
      if (v !== undefined && v >= 0) t[key] = v;
    }
    r.timing = t;
  }
  for (const key of ['transferSize', 'resourceSize', 'unusedBytes'] as const) {
    const v = num(raw[key]);
    if (v !== undefined && v >= 0) r[key] = v;
  }
  const enc = str(raw.contentEncoding, 40);
  if (enc) r.contentEncoding = enc.toLowerCase();
  const cc = str(raw.cacheControl, 200);
  if (cc !== undefined) r.cacheControl = cc;
  if (raw.fromCache === true) r.fromCache = true;
  if (raw.failed === true) r.failed = true;
  const rb = raw.renderBlocking;
  if (rb === 'yes' || rb === 'probable' || rb === 'no') r.renderBlocking = rb as RenderBlocking;
  r.thirdParty = !url.startsWith('data:') && !url.startsWith('blob:') && siteOf(url) !== pageSite;
  return r;
}

function normalizeTask(raw: unknown): LongTask | undefined {
  if (!isObject(raw)) return undefined;
  const start = num(raw.start);
  const duration = num(raw.duration);
  if (start === undefined || duration === undefined || duration <= 0) return undefined;
  const attribution = Array.isArray(raw.attribution)
    ? raw.attribution
        .filter(isObject)
        .map((a) => ({ url: str(a.url, LIMITS.urlLength) ?? '', duration: Math.max(0, num(a.duration) ?? 0), ...(str(a.invoker, 200) ? { invoker: str(a.invoker, 200)! } : {}) }))
        .filter((a) => a.url && a.duration > 0)
        .slice(0, 20)
    : [];
  return { start, duration, attribution };
}

function normalizeShift(raw: unknown): LayoutShift | undefined {
  if (!isObject(raw)) return undefined;
  const value = num(raw.value);
  if (value === undefined || value < 0) return undefined;
  const shift: LayoutShift = { value, sources: [] };
  const time = num(raw.time);
  if (time !== undefined) shift.time = time;
  if (raw.hadRecentInput === true) shift.hadRecentInput = true;
  if (Array.isArray(raw.sources)) {
    shift.sources = raw.sources.filter(isObject).slice(0, 10).map((s) => ({
      ...(str(s.selector, 300) ? { selector: str(s.selector, 300)! } : {}),
      ...(str(s.tag, 30) ? { tag: str(s.tag, 30)! } : {}),
      ...(rect(s.previousRect) ? { previousRect: rect(s.previousRect)! } : {}),
      ...(rect(s.currentRect) ? { currentRect: rect(s.currentRect)! } : {}),
    }));
  }
  if (Array.isArray(raw.causeHints)) shift.causeHints = raw.causeHints.map((h) => str(h, 200)).filter(isDefined).slice(0, 5);
  return shift;
}

function normalizeImage(raw: unknown): ImageInfo | undefined {
  if (!isObject(raw)) return undefined;
  const url = str(raw.url, LIMITS.urlLength);
  if (!url) return undefined;
  const img: ImageInfo = { url };
  const selector = str(raw.selector, 300);
  if (selector) img.selector = selector;
  for (const key of ['naturalWidth', 'naturalHeight', 'displayWidth', 'displayHeight', 'wastedBytesHint'] as const) {
    const v = num(raw[key]);
    if (v !== undefined && v >= 0) img[key] = v;
  }
  if (raw.loading === 'lazy' || raw.loading === 'eager') img.loading = raw.loading;
  if (raw.fetchPriority === 'high' || raw.fetchPriority === 'low' || raw.fetchPriority === 'auto') img.fetchPriority = raw.fetchPriority;
  if (typeof raw.hasDimensions === 'boolean') img.hasDimensions = raw.hasDimensions;
  if (typeof raw.inViewport === 'boolean') img.inViewport = raw.inViewport;
  return img;
}

function normalizeLcp(raw: unknown): LcpElement | undefined {
  if (!isObject(raw)) return undefined;
  const kinds = ['image', 'text', 'video', 'background-image', 'unknown'];
  const el: LcpElement = { kind: kinds.includes(raw.kind as string) ? (raw.kind as LcpElement['kind']) : 'unknown' };
  const tag = str(raw.tag, 30);
  if (tag) el.tag = tag;
  const selector = str(raw.selector, 300);
  if (selector) el.selector = selector;
  const url = str(raw.url, LIMITS.urlLength);
  if (url) el.url = url;
  const size = num(raw.size);
  if (size !== undefined) el.size = size;
  const rid = str(raw.resourceId, 120);
  if (rid) el.resourceId = rid;
  return el;
}

function rect(raw: unknown) {
  if (!isObject(raw)) return undefined;
  const x = num(raw.x), y = num(raw.y), width = num(raw.width), height = num(raw.height);
  return x !== undefined && y !== undefined && width !== undefined && height !== undefined ? { x, y, width, height } : undefined;
}
