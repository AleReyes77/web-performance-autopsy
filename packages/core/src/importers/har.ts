// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * HAR 1.2 importer (Chrome/Edge DevTools, Firefox, WebPageTest). A HAR holds network data only: the
 * waterfall, timings, sizes, priorities and initiators. Paint metrics, main-thread work and layout
 * shifts are not in it, so the autopsy explains the network side of the load.
 */
import { inferType, isObject, normalizePriority, num, str } from '../validate.js';

interface Header {
  name: string;
  value: string;
}

export function importHar(input: unknown): Record<string, unknown> {
  if (!isObject(input) || !isObject(input.log) || !Array.isArray(input.log.entries)) {
    throw new Error('Not a HAR file.');
  }
  const log = input.log;
  const pages = Array.isArray(log.pages) ? log.pages.filter(isObject) : [];
  const page = pages[0];
  const pageId = str(page?.id, 200);
  const entries = (log.entries as unknown[])
    .filter(isObject)
    .filter((e) => !pageId || pages.length <= 1 || e.pageref === undefined || e.pageref === pageId);

  const starts = entries.map((e) => Date.parse(String(e.startedDateTime))).filter(Number.isFinite);
  const pageStart = page ? Date.parse(String(page.startedDateTime)) : Number.NaN;
  const navStart = Number.isFinite(pageStart) ? Math.min(pageStart, ...starts) : Math.min(...starts);
  if (!Number.isFinite(navStart)) throw new Error('HAR entries have no valid start times.');

  const pos = (v: unknown) => {
    const n = num(v);
    return n !== undefined && n > 0 ? n : 0;
  };

  const resources = entries.map((e, i) => {
    const request = isObject(e.request) ? e.request : {};
    const response = isObject(e.response) ? e.response : {};
    const content = isObject(response.content) ? response.content : {};
    const timings = isObject(e.timings) ? e.timings : {};
    const url = str(request.url, 4096) ?? '';
    const start = Date.parse(String(e.startedDateTime)) - navStart;
    const queueing = pos(timings.blocked);
    const dns = pos(timings.dns);
    const tls = pos(timings.ssl);
    const connect = Math.max(0, pos(timings.connect) - tls); // HAR "connect" includes TLS
    const send = pos(timings.send);
    const wait = pos(timings.wait);
    const receive = pos(timings.receive);
    const responseStart = start + queueing + dns + connect + tls + send + wait;
    const total = pos(e.time);
    const end = Math.max(responseStart + receive, start + total);
    const mimeType = (str(content.mimeType, 120) ?? '').split(';')[0]!.trim() || undefined;
    const headers = Array.isArray(response.headers) ? (response.headers.filter(isObject) as unknown as Header[]) : [];
    const header = (name: string) => headers.find((h) => typeof h.name === 'string' && h.name.toLowerCase() === name)?.value;
    const transferSize = num(response._transferSize) ?? pos(response.headersSize) + pos(response.bodySize);
    const status = num(response.status);
    const initiator = isObject(e._initiator) ? e._initiator : undefined;
    let initiatorUrl = str(initiator?.url, 4096);
    if (!initiatorUrl && isObject(initiator?.stack)) initiatorUrl = firstStackUrl(initiator.stack);
    const initiatorType = str(initiator?.type, 30);
    const fromCache = typeof e._fromCache === 'string' && e._fromCache !== '';
    return {
      id: str(e._requestId, 120) ?? `r${i + 1}`,
      url,
      method: str(request.method, 16),
      type: inferType(e._resourceType, mimeType, url),
      mimeType,
      status,
      protocol: str(response.httpVersion, 24),
      priority: normalizePriority(e._priority),
      initiator: initiatorType
        ? { type: mapInitiator(initiatorType), ...(initiatorUrl ? { url: initiatorUrl } : {}) }
        : undefined,
      startTime: start,
      responseStart,
      endTime: end,
      timing: { queueing, dns, connect, tls, wait, download: receive },
      transferSize: fromCache ? 0 : transferSize,
      resourceSize: num(content.size),
      contentEncoding: header('content-encoding'),
      cacheControl: header('cache-control'),
      fromCache: fromCache || undefined,
      failed: status === 0 || undefined,
    };
  });

  const pageTimings = isObject(page?.pageTimings) ? page.pageTimings : {};
  const relative = (v: unknown) => {
    const n = num(v);
    return n !== undefined && n >= 0 ? n + (Number.isFinite(pageStart) ? pageStart - navStart : 0) : undefined;
  };
  const doc = resources.find((r) => r.type === 'document' && (r.status === undefined || r.status < 300 || r.status >= 400));
  const domContentLoaded = relative(pageTimings.onContentLoad);

  // Render-blocking heuristic (HAR has no render-blocking flag): parser-inserted CSS, and parser-inserted
  // scripts with High priority (Chromium gives async/defer scripts Low priority), requested before DCL.
  for (const r of resources) {
    if (r.initiator?.type !== 'parser' || (domContentLoaded !== undefined && r.startTime > domContentLoaded)) continue;
    if (r.type === 'stylesheet' && (r.priority === 'VeryHigh' || r.priority === 'High')) Object.assign(r, { renderBlocking: 'probable' });
    if (r.type === 'script' && r.priority === 'High') Object.assign(r, { renderBlocking: 'probable' });
  }

  // Content fetched by JavaScript after "load" is invisible to the load time: say so instead of hiding it.
  const loadAt = relative(pageTimings.onLoad);
  const late = loadAt === undefined ? [] : resources.filter((r) => r.startTime > loadAt && !r.fromCache).sort((a, b) => (b.transferSize ?? 0) - (a.transferSize ?? 0));
  const lateBytes = late.reduce((s, r) => s + (r.transferSize ?? 0), 0);
  const lateWarning = late.length
    ? [
        `${late.length} request(s) (${Math.round(lateBytes / 1000)} KB) started after the load event, the largest ${late[0]!.url}. Content loaded by JavaScript after "load" is not reflected in the load time; use the live collector to measure when it appears (LCP).`,
      ]
    : [];

  const creator = isObject(log.creator) ? `${str(log.creator.name, 60) ?? ''} ${str(log.creator.version, 30) ?? ''}`.trim() : '';
  const fcp = relative(page?._firstContentfulPaint);
  const lcp = relative(page?._largestContentfulPaint ?? page?.['_chromeUserTiming.LargestContentfulPaint']);
  return {
    schemaVersion: 1,
    url: doc?.url ?? str(page?.title, 4096) ?? resources[0]?.url ?? 'unknown',
    finalUrl: doc?.url,
    collectedAt: Number.isFinite(navStart) ? new Date(navStart).toISOString() : undefined,
    source: 'har',
    environment: { notes: [creator ? `HAR created by ${creator}` : 'HAR file'] },
    metrics: {
      ttfb: doc?.responseStart,
      ...(fcp !== undefined ? { fcp } : {}),
      ...(lcp !== undefined ? { lcp } : {}),
      domContentLoaded,
      load: relative(pageTimings.onLoad),
    },
    resources,
    hasMainThreadData: false,
    warnings: [
      'HAR files contain network data only: paint timing, JavaScript execution and layout shifts are not part of the evidence. Use the live collector for a complete autopsy.',
      ...(resources.some((r) => r.priority === undefined)
        ? ['Request priorities are missing (not a Chromium HAR): render-blocking detection is limited.']
        : []),
      ...lateWarning,
    ],
  };
}

function mapInitiator(type: string): string {
  switch (type) {
    case 'parser':
      return 'parser';
    case 'script':
      return 'script';
    case 'preload':
    case 'preflight':
      return 'preload';
    case 'redirect':
      return 'redirect';
    default:
      return 'other';
  }
}

function firstStackUrl(stack: Record<string, unknown>, depth = 0): string | undefined {
  if (depth > 20) return undefined;
  const frames = Array.isArray(stack.callFrames) ? stack.callFrames.filter(isObject) : [];
  for (const frame of frames) {
    const url = str(frame.url, 4096);
    if (url) return url;
  }
  return isObject(stack.parent) ? firstStackUrl(stack.parent, depth + 1) : undefined;
}
