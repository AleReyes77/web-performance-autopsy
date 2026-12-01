// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Live collection: one cold load per run in a fresh headless browser profile, with throttled network
 * and CPU, recording every request (CDP Network), the browser's performance entries (in-page probe)
 * and JavaScript coverage. Several runs are reduced to the median run.
 */
import {
  derive,
  normalizeSnapshot,
  normalizePriority,
  VERSION,
  type InitiatorType,
  type LayoutShift,
  type LongTask,
  type MetricId,
  type NetworkConditions,
  type PageSnapshot,
  type Resource,
} from '@web-performance-autopsy/core';
import { launchBrowser, type LaunchOptions } from './browser.js';
import { CdpSession } from './cdp.js';
import { usageByUrl, type ScriptCoverage } from './coverage.js';
import { DEVICES, NETWORKS, type DevicePreset, type NetworkPreset } from './presets.js';
import { PROBE_SOURCE, PROBE_WORLD } from './probe.js';

export class CollectError extends Error {
  override name = 'CollectError';
}

export interface CollectOptions extends LaunchOptions {
  device?: DevicePreset;
  network?: NetworkPreset;
  /** CPU slowdown multiplier (defaults to the device preset: 4 on mobile, 1 on desktop). */
  cpuSlowdown?: number;
  runs?: number;
  /** Max time for one page load, in ms. */
  loadTimeoutMs?: number;
  /** Quiet network window that ends the load, in ms. */
  quietMs?: number;
  onProgress?: (message: string) => void;
}

/** Only http(s) pages can be collected: no file://, chrome://, data: or javascript: URLs. */
export function assertCollectableUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CollectError(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new CollectError(`Only http:// and https:// pages can be analyzed (got ${url.protocol}).`);
  }
  if (url.username || url.password) throw new CollectError('URLs with embedded credentials are not accepted.');
  return url.href;
}

export async function collect(rawUrl: string, options: CollectOptions = {}): Promise<PageSnapshot> {
  const url = assertCollectableUrl(rawUrl);
  const runs = Math.max(1, Math.min(9, Math.floor(options.runs ?? 1)));
  const snapshots: PageSnapshot[] = [];
  for (let i = 0; i < runs; i++) {
    options.onProgress?.(runs > 1 ? `Run ${i + 1}/${runs}: loading ${url}` : `Loading ${url}`);
    snapshots.push(await collectOnce(url, options));
  }
  return reduceRuns(snapshots);
}

/** Picks the median run (by LCP, else load) and keeps every run's metrics as samples. */
export function reduceRuns(snapshots: PageSnapshot[]): PageSnapshot {
  if (snapshots.length === 1) return snapshots[0]!;
  const metricsOf = (s: PageSnapshot) => {
    const d = derive(normalizeSnapshot(s));
    return { lcp: d.lcp, fcp: d.fcp, cls: d.cls, tbt: d.tbt, ttfb: d.ttfb, load: d.load } as Partial<Record<MetricId, number>>;
  };
  const all = snapshots.map((s) => ({ s, m: metricsOf(s) }));
  const key: MetricId = all.every((x) => x.m.lcp !== undefined) ? 'lcp' : 'load';
  const sorted = [...all].sort((a, b) => (a.m[key] ?? 0) - (b.m[key] ?? 0));
  const median = sorted[Math.floor((sorted.length - 1) / 2)]!;
  const samples: Partial<Record<MetricId, number[]>> = {};
  for (const id of ['lcp', 'fcp', 'cls', 'tbt', 'ttfb', 'load'] as MetricId[]) {
    const values = all.map((x) => x.m[id]).filter((v): v is number => v !== undefined);
    if (values.length) samples[id] = values;
  }
  return { ...median.s, runs: snapshots.length, metricSamples: samples };
}

interface RequestRecord {
  id: string;
  url: string;
  method: string;
  type?: string;
  priority?: string;
  initiator?: { type: InitiatorType; url?: string };
  willBeSent: number; // monotonic ms
  timing?: Record<string, number>;
  status?: number;
  mimeType?: string;
  protocol?: string;
  headers?: Record<string, string>;
  fromCache?: boolean;
  finished?: number;
  encodedDataLength?: number;
  decodedLength: number;
  failed?: boolean;
  redirect?: boolean;
}

async function collectOnce(url: string, options: CollectOptions): Promise<PageSnapshot> {
  const device = DEVICES[options.device ?? 'mobile'];
  const networkName = options.network ?? device.network;
  const network: NetworkConditions | undefined = networkName === 'none' ? undefined : NETWORKS[networkName];
  const cpuSlowdown = options.cpuSlowdown ?? device.cpuSlowdown;
  const loadTimeout = options.loadTimeoutMs ?? 60_000;
  const quietMs = options.quietMs ?? 1500;
  const warnings: string[] = [];

  const browser = await launchBrowser(options);
  try {
    const { connection } = browser;
    const version = await connection.send<{ product?: string; userAgent?: string }>('Browser.getVersion');
    await connection.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => undefined);
    const { targetId } = await connection.send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await connection.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const page = new CdpSession(connection, sessionId);

    // ── recorders ──
    const requests = new Map<string, RequestRecord>();
    const order: RequestRecord[] = [];
    let mainFrameId: string | undefined;
    let probeContext: number | undefined;
    let loadFired = false;
    let lastActivity = Date.now();
    const inflight = new Set<string>();

    page.on('Network.requestWillBeSent', (p) => {
      lastActivity = Date.now();
      const requestId = String(p.requestId);
      const request = (p.request ?? {}) as Record<string, unknown>;
      const prev = requests.get(requestId);
      if (prev && p.redirectResponse) {
        // Same request id continues after a redirect: archive the hop as its own entry.
        const rr = p.redirectResponse as Record<string, unknown>;
        prev.status = Number(rr.status);
        prev.mimeType = String(rr.mimeType ?? '');
        prev.timing = rr.timing as Record<string, number> | undefined;
        prev.protocol = rr.protocol as string | undefined;
        prev.finished = Number(p.timestamp) * 1000;
        prev.redirect = true;
        prev.id = `${requestId}:redirect:${order.filter((r) => r.id.startsWith(`${requestId}:`)).length + 1}`;
        requests.delete(requestId);
      }
      const initiator = (p.initiator ?? {}) as Record<string, unknown>;
      const rec: RequestRecord = {
        id: requestId,
        url: String(request.url ?? ''),
        method: String(request.method ?? 'GET'),
        type: typeof p.type === 'string' ? p.type : undefined,
        priority: typeof request.initialPriority === 'string' ? request.initialPriority : undefined,
        initiator: mapInitiator(initiator),
        willBeSent: Number(p.timestamp) * 1000,
        decodedLength: 0,
      };
      if (!mainFrameId && p.type === 'Document') mainFrameId = String(p.frameId ?? '');
      requests.set(requestId, rec);
      order.push(rec);
      inflight.add(requestId);
    });
    page.on('Network.responseReceived', (p) => {
      lastActivity = Date.now();
      const rec = requests.get(String(p.requestId));
      if (!rec) return;
      const r = (p.response ?? {}) as Record<string, unknown>;
      rec.status = Number(r.status);
      rec.mimeType = typeof r.mimeType === 'string' ? r.mimeType : undefined;
      rec.protocol = typeof r.protocol === 'string' ? r.protocol : undefined;
      rec.timing = r.timing as Record<string, number> | undefined;
      rec.headers = lowerKeys(r.headers);
      rec.fromCache = r.fromDiskCache === true || r.fromPrefetchCache === true || r.fromServiceWorker === true;
      if (typeof p.type === 'string') rec.type = p.type;
    });
    page.on('Network.dataReceived', (p) => {
      lastActivity = Date.now();
      const rec = requests.get(String(p.requestId));
      if (rec) rec.decodedLength += Number(p.dataLength) || 0;
    });
    page.on('Network.loadingFinished', (p) => {
      lastActivity = Date.now();
      const id = String(p.requestId);
      inflight.delete(id);
      const rec = requests.get(id);
      if (!rec) return;
      rec.finished = Number(p.timestamp) * 1000;
      rec.encodedDataLength = Number(p.encodedDataLength);
    });
    page.on('Network.loadingFailed', (p) => {
      lastActivity = Date.now();
      const id = String(p.requestId);
      inflight.delete(id);
      const rec = requests.get(id);
      if (!rec) return;
      rec.finished = Number(p.timestamp) * 1000;
      rec.failed = true;
    });
    page.on('Page.loadEventFired', () => {
      loadFired = true;
    });
    page.on('Page.javascriptDialogOpening', () => {
      void page.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined);
    });
    page.on('Runtime.executionContextCreated', (p) => {
      const ctx = (p.context ?? {}) as Record<string, unknown>;
      const aux = (ctx.auxData ?? {}) as Record<string, unknown>;
      if (ctx.name === PROBE_WORLD && (!mainFrameId || aux.frameId === mainFrameId)) probeContext = Number(ctx.id);
    });

    // ── setup ──
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
    await page.send('Network.setCacheDisabled', { cacheDisabled: true });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SOURCE, worldName: PROBE_WORLD });
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: device.width,
      height: device.height,
      deviceScaleFactor: device.deviceScaleFactor,
      mobile: device.mobile,
    });
    if (device.mobile) {
      await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      const ua = mobileUserAgent(version.userAgent ?? '');
      if (ua) await page.send('Network.setUserAgentOverride', { userAgent: ua, platform: 'Android' });
    }
    if (network) {
      await page.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: network.latencyMs,
        downloadThroughput: (network.downloadKbps * 1024) / 8,
        uploadThroughput: (network.uploadKbps * 1024) / 8,
      });
    }
    if (cpuSlowdown > 1) await page.send('Emulation.setCPUThrottlingRate', { rate: cpuSlowdown });
    await page.send('Profiler.enable');
    await page.send('Profiler.startPreciseCoverage', { callCount: false, detailed: true });

    // ── navigate ──
    const nav = await page.send<{ errorText?: string; frameId?: string }>('Page.navigate', { url });
    if (nav.errorText) throw new CollectError(`Navigation failed: ${nav.errorText}`);
    mainFrameId = nav.frameId ?? mainFrameId;
    const started = Date.now();
    while (Date.now() - started < loadTimeout) {
      await sleep(100);
      if (loadFired && inflight.size === 0 && Date.now() - lastActivity >= quietMs) break;
    }
    if (!loadFired) warnings.push(`The load event did not fire within ${Math.round(loadTimeout / 1000)} s; the evidence covers what loaded until then.`);
    else if (Date.now() - started >= loadTimeout) warnings.push('The network never went quiet (polling or streaming requests); collection stopped at the time limit.');
    await sleep(500); // let LCP and layout-shift entries settle

    // ── read evidence ──
    const coverage = await page.send<{ result: ScriptCoverage[] }>('Profiler.takePreciseCoverage').catch(() => ({ result: [] }));
    await page.send('Profiler.stopPreciseCoverage').catch(() => undefined);
    const evaluation = await page.send<{ result?: { value?: ProbeData }; exceptionDetails?: unknown }>('Runtime.evaluate', {
      expression: 'globalThis.__perfAutopsyProbe && globalThis.__perfAutopsyProbe.collect()',
      returnByValue: true,
      ...(probeContext !== undefined ? { contextId: probeContext } : {}),
    });
    const probe = evaluation.result?.value;
    if (!probe) throw new CollectError('The in-page probe returned no data (the page may block script execution or navigated away).');
    if (!probe.supported?.['long-animation-frame']) warnings.push('This browser does not support Long Animation Frames: long tasks cannot be attributed to scripts.');

    return buildSnapshot({
      url,
      probe,
      order,
      coverage: coverage.result ?? [],
      environment: {
        browser: version.product,
        userAgent: probe.userAgent,
        device: device.device,
        viewport: probe.viewport ?? { width: device.width, height: device.height, deviceScaleFactor: device.deviceScaleFactor },
        ...(network ? { network } : {}),
        cpuSlowdown,
        notes: [`perf-autopsy ${VERSION} live collection (DevTools throttling, cold cache, fresh profile)`],
      },
      warnings,
    });
  } finally {
    await browser.close();
  }
}

interface ProbeData {
  href: string;
  userAgent: string;
  viewport?: { width: number; height: number; deviceScaleFactor: number };
  navigation?: { fetchStart: number; requestStart: number; responseStart: number; domContentLoaded: number; load: number; redirectCount: number };
  fcp?: number;
  lcp: { time: number; size: number; url?: string; tag?: string; selector?: string }[];
  shifts: { time: number; value: number; hadRecentInput: boolean; sources: LayoutShift['sources'] }[];
  tasks: { start: number; duration: number }[];
  frames: { start: number; duration: number; scripts: { url: string; start: number; duration: number; invoker: string }[] }[];
  supported?: Record<string, boolean>;
  resources: { url: string; renderBlockingStatus?: string; initiatorType?: string }[];
  images: Record<string, unknown>[];
  dom?: { nodes: number; depth: number };
}

interface BuildInput {
  url: string;
  probe: ProbeData;
  order: RequestRecord[];
  coverage: ScriptCoverage[];
  environment: NonNullable<PageSnapshot['environment']>;
  warnings: string[];
}

/** Turns raw CDP records and probe data into a snapshot on the page's own clock (time origin = 0). */
export function buildSnapshot(input: BuildInput): PageSnapshot {
  const { probe, order, warnings } = input;
  const nav = probe.navigation;
  const records = order.filter((r) => r.url && !r.url.startsWith('data:') && r.finished !== undefined);
  const documents = records.filter((r) => r.type === 'Document');
  const mainDoc = documents.find((r) => !r.redirect && sameDocument(r.url, probe.href)) ?? documents.find((r) => !r.redirect);

  // Align the monotonic CDP clock with the page's time origin using the document's first byte.
  let origin = mainDoc ? mainDoc.willBeSent - (nav?.fetchStart ?? 0) : records[0]?.willBeSent ?? 0;
  if (mainDoc?.timing && nav && nav.responseStart > 0) {
    const t = mainDoc.timing;
    const firstByte = (t.requestTime ?? 0) * 1000 + (t.receiveHeadersStart && t.receiveHeadersStart > 0 ? t.receiveHeadersStart : t.receiveHeadersEnd ?? 0);
    if (firstByte > 0) origin = firstByte - nav.responseStart;
  }
  const firstRedirect = documents.find((r) => r.redirect);
  if (firstRedirect) origin = Math.min(origin, firstRedirect.willBeSent);

  const blocking = new Map(probe.resources.map((r) => [r.url, r.renderBlockingStatus]));
  const usage = usageByUrl(input.coverage);
  const byUrl = new Map<string, RequestRecord>();
  for (const r of records) if (!byUrl.has(r.url)) byUrl.set(r.url, r);

  const resources: Resource[] = records.map((r) => {
    const t = r.timing;
    const start = r.willBeSent - origin;
    const end = Math.max(start, (r.finished ?? r.willBeSent) - origin);
    const res: Resource = {
      id: r.id,
      url: r.url,
      method: r.method,
      type: mapType(r.type, r.mimeType),
      startTime: round(start),
      endTime: round(end),
    };
    if (r.mimeType) res.mimeType = r.mimeType;
    if (r.status !== undefined && Number.isFinite(r.status)) res.status = r.status;
    if (r.protocol) res.protocol = r.protocol;
    const priority = normalizePriority(r.priority);
    if (priority) res.priority = priority;
    if (r.initiator) res.initiator = { ...r.initiator };
    if (t && t.requestTime) {
      const base = t.requestTime * 1000;
      const firstNet = [t.dnsStart, t.connectStart, t.sendStart].find((v) => v !== undefined && v >= 0) ?? 0;
      const headers = t.receiveHeadersStart && t.receiveHeadersStart > 0 ? t.receiveHeadersStart : t.receiveHeadersEnd ?? 0;
      res.responseStart = round(Math.min(end, Math.max(start, base + headers - origin)));
      res.timing = {
        queueing: round(Math.max(0, base - r.willBeSent + firstNet)),
        dns: round(t.dnsStart !== undefined && t.dnsStart >= 0 ? t.dnsEnd! - t.dnsStart : 0),
        connect: round(t.connectStart !== undefined && t.connectStart >= 0 ? (t.sslStart !== undefined && t.sslStart >= 0 ? t.sslStart : t.connectEnd!) - t.connectStart : 0),
        tls: round(t.sslStart !== undefined && t.sslStart >= 0 ? t.sslEnd! - t.sslStart : 0),
        wait: round(Math.max(0, headers - (t.sendEnd ?? 0))),
        download: round(Math.max(0, end - res.responseStart)),
      };
    }
    if (r.encodedDataLength !== undefined && Number.isFinite(r.encodedDataLength)) res.transferSize = r.encodedDataLength;
    if (r.decodedLength > 0) res.resourceSize = r.decodedLength;
    const encoding = r.headers?.['content-encoding'];
    if (encoding) res.contentEncoding = encoding.toLowerCase();
    const cc = r.headers?.['cache-control'];
    if (cc !== undefined) res.cacheControl = cc;
    if (r.fromCache) res.fromCache = true;
    if (r.failed) res.failed = true;
    const rb = blocking.get(r.url);
    if (rb === 'blocking') res.renderBlocking = 'yes';
    else if (rb === 'non-blocking') res.renderBlocking = 'no';
    const u = usage.get(r.url);
    if (u && res.type === 'script' && res.resourceSize) res.unusedBytes = Math.round((u.unusedChars / u.totalChars) * res.resourceSize);
    return res;
  });

  // An initiator that is a stylesheet means a CSS-discovered resource (background image, font, @import).
  const typeByUrl = new Map(resources.map((r) => [r.url, r.type]));
  for (const r of resources) {
    if (r.initiator?.url && typeByUrl.get(r.initiator.url) === 'stylesheet' && r.initiator.type === 'parser') r.initiator.type = 'stylesheet';
  }

  // Long tasks, attributed with the scripts of the long animation frames that overlap them.
  const longTasks: LongTask[] = probe.tasks.map((task) => {
    const end = task.start + task.duration;
    const scripts = probe.frames
      .flatMap((f) => f.scripts)
      .filter((s) => s.url && s.start < end && s.start + s.duration > task.start)
      .map((s) => ({ url: s.url, duration: round(Math.min(end, s.start + s.duration) - Math.max(task.start, s.start)), invoker: s.invoker || undefined }))
      .filter((s) => s.duration > 0);
    const merged = new Map<string, { url: string; duration: number; invoker?: string }>();
    for (const s of scripts) {
      const m = merged.get(s.url) ?? { url: s.url, duration: 0, ...(s.invoker ? { invoker: s.invoker } : {}) };
      m.duration += s.duration;
      merged.set(s.url, m);
    }
    return { start: round(task.start), duration: round(task.duration), attribution: [...merged.values()] };
  });

  const lastLcp = probe.lcp[probe.lcp.length - 1];
  const lcpTag = lastLcp?.tag?.toUpperCase();
  const lcpKind = !lastLcp ? undefined : lastLcp.url ? (lcpTag === 'IMG' || lcpTag === 'IMAGE' ? 'image' : lcpTag === 'VIDEO' ? 'video' : 'background-image') : 'text';
  const lcpRes = lastLcp?.url ? byUrl.get(lastLcp.url) : undefined;
  if (probe.href && mainDoc && !sameDocument(mainDoc.url, probe.href)) warnings.push(`The page ended on ${probe.href}.`);
  if (mainDoc?.status && mainDoc.status >= 400) warnings.push(`The page answered with HTTP ${mainDoc.status}: the autopsy describes an error page.`);

  const snapshot: PageSnapshot = {
    schemaVersion: 1,
    url: input.url,
    finalUrl: probe.href || mainDoc?.url || input.url,
    collectedAt: new Date().toISOString(),
    source: 'browser',
    environment: input.environment,
    metrics: {
      ...(nav && nav.responseStart > 0 ? { ttfb: round(nav.responseStart) } : {}),
      ...(probe.fcp !== undefined ? { fcp: round(probe.fcp) } : {}),
      ...(lastLcp ? { lcp: round(lastLcp.time) } : {}),
      ...(nav && nav.domContentLoaded > 0 ? { domContentLoaded: round(nav.domContentLoaded) } : {}),
      ...(nav && nav.load > 0 ? { load: round(nav.load) } : {}),
    },
    ...(lastLcp
      ? {
          lcpElement: {
            kind: lcpKind as 'image' | 'text' | 'video' | 'background-image',
            ...(lastLcp.tag ? { tag: lastLcp.tag } : {}),
            ...(lastLcp.selector ? { selector: lastLcp.selector } : {}),
            ...(lastLcp.url ? { url: lastLcp.url } : {}),
            size: lastLcp.size,
            ...(lcpRes ? { resourceId: lcpRes.id } : {}),
          },
        }
      : {}),
    resources,
    longTasks,
    layoutShifts: probe.shifts.map((s) => ({ time: round(s.time), value: s.value, hadRecentInput: s.hadRecentInput, sources: s.sources })),
    images: probe.images as unknown as PageSnapshot['images'],
    ...(probe.dom ? { dom: probe.dom } : {}),
    hasMainThreadData: probe.supported?.longtask !== false,
    warnings,
  };
  return normalizeSnapshot(snapshot);
}

function mapInitiator(initiator: Record<string, unknown>): RequestRecord['initiator'] {
  const type = String(initiator.type ?? 'other');
  let url = typeof initiator.url === 'string' && initiator.url ? initiator.url : undefined;
  if (!url && initiator.stack) url = stackUrl(initiator.stack as Record<string, unknown>);
  const mapped: InitiatorType = type === 'parser' ? 'parser' : type === 'script' ? 'script' : type === 'preload' ? 'preload' : type === 'redirect' ? 'redirect' : 'other';
  return { type: mapped, ...(url ? { url } : {}) };
}

function stackUrl(stack: Record<string, unknown>, depth = 0): string | undefined {
  if (depth > 20) return undefined;
  const frames = Array.isArray(stack.callFrames) ? (stack.callFrames as Record<string, unknown>[]) : [];
  for (const f of frames) if (typeof f.url === 'string' && f.url) return f.url;
  return stack.parent ? stackUrl(stack.parent as Record<string, unknown>, depth + 1) : undefined;
}

const TYPE_MAP: Record<string, Resource['type']> = {
  Document: 'document',
  Script: 'script',
  Stylesheet: 'stylesheet',
  Image: 'image',
  Font: 'font',
  Fetch: 'fetch',
  XHR: 'xhr',
  Media: 'media',
};

function mapType(type: string | undefined, mime?: string): Resource['type'] {
  if (type && TYPE_MAP[type]) return TYPE_MAP[type]!;
  if (mime?.startsWith('image/')) return 'image';
  return 'other';
}

function lowerKeys(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers as Record<string, unknown>)) out[k.toLowerCase()] = String(v);
  }
  return out;
}

function sameDocument(a: string, b: string): boolean {
  return a.split('#')[0] === b.split('#')[0];
}

/** Turns the desktop UA into an Android one of the same version (as Lighthouse does for mobile). */
export function mobileUserAgent(desktop: string): string | undefined {
  const version = /(?:Chrome|HeadlessChrome)\/([\d.]+)/.exec(desktop)?.[1];
  if (!version) return undefined;
  return `Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Mobile Safari/537.36`;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
