// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Lighthouse (v10+) and PageSpeed Insights API importer. Lighthouse audits are turned back into raw
 * evidence (requests, long tasks, layout shifts, image facts) so the causal engine can connect them;
 * PageSpeed field data (CrUX) is kept as real-user metrics.
 */
import { inferType, isObject, normalizePriority, num, str } from '../validate.js';

type Obj = Record<string, unknown>;

export function importLighthouse(input: unknown): Obj {
  if (!isObject(input)) throw new Error('Not a Lighthouse report.');
  const psi = isObject(input.lighthouseResult) ? input : undefined;
  const lhr = (psi ? psi.lighthouseResult : input) as Obj;
  const audits = isObject(lhr.audits) ? lhr.audits : {};
  const audit = (id: string): Obj | undefined => (isObject(audits[id]) ? (audits[id] as Obj) : undefined);
  const items = (id: string): Obj[] => {
    const details = audit(id)?.details;
    return isObject(details) && Array.isArray(details.items) ? details.items.filter(isObject) : [];
  };

  const settings = isObject(lhr.configSettings) ? lhr.configSettings : {};
  const simulated = settings.throttlingMethod === 'simulate' || settings.throttlingMethod === undefined;
  const finalUrl = str(lhr.finalDisplayedUrl, 4096) ?? str(lhr.finalUrl, 4096) ?? str(lhr.requestedUrl, 4096) ?? 'unknown';
  const requestedUrl = str(lhr.requestedUrl, 4096) ?? finalUrl;
  const warnings: string[] = [];

  // ── metrics ──
  const m = items('metrics')[0] ?? {};
  const pick = (lab: string, observed: string) => num(simulated ? m[observed] ?? m[lab] : m[lab] ?? m[observed]);
  if (simulated) {
    warnings.push(
      'Lighthouse used simulated throttling: the autopsy uses the observed (unthrottled) timeline so that metrics and requests share one clock. Absolute values differ from the Lighthouse score; for an exact causal timeline use the live collector or Lighthouse with devtools throttling.',
    );
  }

  // ── requests ──
  const chainsParent = new Map<string, string>();
  const chainsDetails = audit('critical-request-chains')?.details;
  if (isObject(chainsDetails) && isObject(chainsDetails.chains)) walkChains(chainsDetails.chains, undefined, chainsParent, 0);
  const blockingUrls = new Set(items('render-blocking-resources').map((i) => str(i.url, 4096)).filter(Boolean));
  for (const i of items('render-blocking-insight')) if (str(i.url, 4096)) blockingUrls.add(str(i.url, 4096));
  const unused = new Map<string, number>();
  for (const i of items('unused-javascript')) {
    const url = str(i.url, 4096);
    const total = num(i.totalBytes);
    const wasted = num(i.wastedBytes);
    if (url && total && wasted !== undefined) unused.set(url, wasted / total);
  }

  const urlToId = new Map<string, string>();
  const resources = items('network-requests').map((r, index) => {
    const url = str(r.url, 4096) ?? '';
    const id = `r${index + 1}`;
    if (!urlToId.has(url)) urlToId.set(url, id);
    const start = num(r.networkRequestTime) ?? num(r.startTime) ?? 0;
    const end = num(r.networkEndTime) ?? num(r.endTime) ?? start;
    const mimeType = str(r.mimeType, 120);
    const resourceSize = num(r.resourceSize);
    const ratio = unused.get(url);
    return {
      id,
      url,
      type: inferType(r.resourceType, mimeType, url),
      mimeType,
      status: num(r.statusCode),
      protocol: str(r.protocol, 24),
      priority: normalizePriority(r.priority),
      startTime: start,
      responseStart: num(r.responseHeadersEndTime),
      endTime: end,
      transferSize: num(r.transferSize),
      resourceSize,
      renderBlocking: blockingUrls.has(url) ? 'yes' : undefined,
      unusedBytes: ratio !== undefined && resourceSize ? Math.round(ratio * resourceSize) : undefined,
      initiator: chainsParent.has(url)
        ? { type: 'parser', url: chainsParent.get(url) }
        : r.isLinkPreload === true
          ? { type: 'preload' }
          : undefined,
      failed: r.finished === false || num(r.statusCode) === -1 || undefined,
    };
  });
  for (const r of resources) {
    const parentUrl = r.initiator?.url;
    if (parentUrl) Object.assign(r.initiator!, { resourceId: urlToId.get(parentUrl) });
  }

  const doc = resources.find((r) => r.type === 'document' && (r.url === finalUrl || r.url === requestedUrl)) ?? resources.find((r) => r.type === 'document');
  const serverTime = num(audit('server-response-time')?.numericValue);
  if (doc && doc.responseStart === undefined && serverTime !== undefined) Object.assign(doc, { responseStart: Math.min(doc.endTime, doc.startTime + serverTime) });
  if (doc && serverTime !== undefined) Object.assign(doc, { timing: { wait: serverTime } });
  const ttfb = num(m.timeToFirstByte) !== undefined && !simulated ? num(m.timeToFirstByte) : doc?.responseStart;

  // ── LCP element ──
  let lcpElement: Obj | undefined;
  const lcpDetails = audit('largest-contentful-paint-element')?.details;
  const lcpNode = findNode(lcpDetails);
  if (lcpNode) {
    const snippet = str(lcpNode.snippet, 2000) ?? '';
    const isImg = /^<img\b/i.test(snippet);
    const src = /\bsrc="([^"]+)"/i.exec(snippet)?.[1];
    const prioritized = items('prioritize-lcp-image')[0];
    const url = src ? resolve(src, finalUrl) : str(prioritized?.url, 4096);
    lcpElement = {
      kind: isImg || url ? 'image' : /^<(video)\b/i.test(snippet) ? 'video' : 'text',
      tag: /^<([a-z0-9-]+)/i.exec(snippet)?.[1]?.toUpperCase(),
      selector: str(lcpNode.selector, 300),
      url,
      resourceId: url ? urlToId.get(url) : undefined,
    };
  }

  // ── long tasks ──
  const longTasks = items('long-tasks').map((t) => {
    const url = str(t.url, 4096);
    const duration = num(t.duration) ?? 0;
    return {
      start: num(t.startTime) ?? 0,
      duration,
      attribution: url && /^https?:/.test(url) ? [{ url, duration }] : [],
    };
  });

  // ── layout shifts ──
  const shiftItems = items('layout-shifts').length ? items('layout-shifts') : items('layout-shift-elements');
  const layoutShifts = shiftItems.map((s) => {
    const node = isObject(s.node) ? s.node : {};
    const sub = isObject(s.subItems) && Array.isArray(s.subItems.items) ? s.subItems.items.filter(isObject) : [];
    return {
      value: num(s.score) ?? num(s.cumulativeLayoutShiftMainFrame) ?? 0,
      sources: [{ selector: str(node.selector, 300), tag: /^<([a-z0-9-]+)/i.exec(str(node.snippet, 500) ?? '')?.[1]?.toUpperCase() }],
      causeHints: sub.map((x) => str(x.cause, 200)).filter(Boolean),
    };
  });

  // ── images ──
  const images = new Map<string, Obj>();
  const image = (url: string) => {
    const existing = images.get(url) ?? { url };
    images.set(url, existing);
    return existing;
  };
  for (const i of items('unsized-images')) {
    const url = str(i.url, 4096);
    if (!url) continue;
    const node = isObject(i.node) ? i.node : {};
    Object.assign(image(url), { hasDimensions: false, selector: str(node.selector, 300) });
  }
  for (const i of items('offscreen-images')) {
    const url = str(i.url, 4096);
    if (url) Object.assign(image(url), { inViewport: false });
  }
  const savings = new Map<string, { total: number; keep: number }>();
  for (const id of ['uses-responsive-images', 'modern-image-formats', 'uses-optimized-images', 'image-delivery-insight']) {
    for (const i of items(id)) {
      const url = str(i.url, 4096);
      const total = num(i.totalBytes);
      const wasted = num(i.wastedBytes);
      if (!url || !total || wasted === undefined) continue;
      const s = savings.get(url) ?? { total, keep: 1 };
      s.keep *= Math.max(0, 1 - wasted / total); // savings of different audits combine multiplicatively
      savings.set(url, s);
    }
  }
  for (const [url, s] of savings) Object.assign(image(url), { wastedBytesHint: Math.round(s.total * (1 - s.keep)) });
  // The audit lists the LCP element even when it passes; only a failing score means it was lazy-loaded.
  const lazyLcp = audit('lcp-lazy-loaded')?.score === 0 && items('lcp-lazy-loaded').length > 0;
  if (lcpElement?.url && lazyLcp) Object.assign(image(String(lcpElement.url)), { loading: 'lazy' });

  // ── environment ──
  const screen = isObject(settings.screenEmulation) ? settings.screenEmulation : {};
  const throttling = isObject(settings.throttling) ? settings.throttling : {};
  const env = isObject(lhr.environment) ? lhr.environment : {};
  const lhVersion = str(lhr.lighthouseVersion, 30);
  const environment = {
    userAgent: str(env.networkUserAgent, 400),
    browser: str(env.hostUserAgent, 200),
    device: settings.formFactor === 'desktop' ? 'desktop' : 'mobile',
    viewport: num(screen.width) ? { width: num(screen.width), height: num(screen.height), deviceScaleFactor: num(screen.deviceScaleFactor) ?? 1 } : undefined,
    network:
      num(throttling.rttMs) !== undefined && num(throttling.throughputKbps) !== undefined
        ? { name: `Lighthouse ${settings.throttlingMethod ?? 'simulate'}`, latencyMs: num(throttling.rttMs), downloadKbps: num(throttling.throughputKbps), uploadKbps: num(throttling.uploadThroughputKbps) }
        : undefined,
    cpuSlowdown: num(throttling.cpuSlowdownMultiplier),
    notes: [`Lighthouse ${lhVersion ?? ''} (${String(settings.throttlingMethod ?? 'simulate')} throttling)`.trim()],
  };

  if (Array.isArray(lhr.runWarnings)) for (const w of lhr.runWarnings) if (str(w, 500)) warnings.push(str(w, 500)!);

  return {
    schemaVersion: 1,
    url: requestedUrl,
    finalUrl,
    collectedAt: str(lhr.fetchTime, 64),
    source: 'lighthouse',
    environment,
    metrics: {
      ttfb,
      fcp: pick('firstContentfulPaint', 'observedFirstContentfulPaint'),
      lcp: pick('largestContentfulPaint', 'observedLargestContentfulPaint'),
      cls: num(m.cumulativeLayoutShift) ?? num(m.observedCumulativeLayoutShift),
      tbt: num(m.totalBlockingTime),
      domContentLoaded: num(m.observedDomContentLoaded),
      load: num(m.observedLoad),
    },
    fieldMetrics: psi ? fieldMetrics(psi.loadingExperience) : undefined,
    lcpElement,
    resources,
    longTasks,
    layoutShifts,
    images: [...images.values()],
    dom: { nodes: num(audit('dom-size')?.numericValue) },
    hasMainThreadData: longTasks.length > 0 || items('bootup-time').length > 0,
    warnings,
  };
}

function walkChains(chains: Obj, parentUrl: string | undefined, out: Map<string, string>, depth: number): void {
  if (depth > 30) return;
  for (const node of Object.values(chains)) {
    if (!isObject(node) || !isObject(node.request)) continue;
    const url = str(node.request.url, 4096);
    if (url && parentUrl && !out.has(url)) out.set(url, parentUrl);
    if (isObject(node.children)) walkChains(node.children, url ?? parentUrl, out, depth + 1);
  }
}

function findNode(details: unknown, depth = 0): Obj | undefined {
  if (!isObject(details) || depth > 4) return undefined;
  if (details.type === 'node') return details;
  if (isObject(details.node) && details.node.type === 'node') return details.node;
  if (Array.isArray(details.items)) {
    for (const item of details.items) {
      const found = findNode(item, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

function resolve(src: string, base: string): string | undefined {
  try {
    return new URL(src.replace(/&amp;/g, '&'), base).href;
  } catch {
    return undefined;
  }
}

const FIELD_KEYS: Record<string, [string, number]> = {
  LARGEST_CONTENTFUL_PAINT_MS: ['lcp', 1],
  FIRST_CONTENTFUL_PAINT_MS: ['fcp', 1],
  CUMULATIVE_LAYOUT_SHIFT_SCORE: ['cls', 0.01],
  INTERACTION_TO_NEXT_PAINT: ['inp', 1],
  EXPERIMENTAL_TIME_TO_FIRST_BYTE: ['ttfb', 1],
};

function fieldMetrics(raw: unknown): Obj[] | undefined {
  if (!isObject(raw) || !isObject(raw.metrics)) return undefined;
  const out: Obj[] = [];
  for (const [key, [id, scale]] of Object.entries(FIELD_KEYS)) {
    const metric = raw.metrics[key];
    if (!isObject(metric)) continue;
    const p = num(metric.percentile);
    if (p !== undefined) out.push({ id, p75: p * scale, category: str(metric.category, 40) });
  }
  return out.length ? out : undefined;
}
