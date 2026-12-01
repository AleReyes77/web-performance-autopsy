// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

import type { Lang, MetricId, Rating, Resource } from './types.js';

/** Core Web Vitals and lab thresholds: [good ≤, poor >]. Sources: web.dev/vitals, Lighthouse scoring. */
export const THRESHOLDS: Record<MetricId, readonly [number, number]> = {
  lcp: [2500, 4000],
  fcp: [1800, 3000],
  cls: [0.1, 0.25],
  inp: [200, 500],
  tbt: [200, 600],
  ttfb: [800, 1800],
  load: [3000, 6000],
};

export function rate(metric: MetricId, value: number): Rating {
  const [good, poor] = THRESHOLDS[metric];
  if (value <= good) return 'good';
  if (value > poor) return 'poor';
  return 'needs-improvement';
}

/** How far a metric is above its "good" threshold, as a fraction of the good→poor span (0 when good). */
export function excess(metric: MetricId, value: number): number {
  const [good, poor] = THRESHOLDS[metric];
  return Math.max(0, (value - good) / (poor - good));
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function sum(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Length of the intersection of [a1, a2] and [b1, b2]. */
export function overlap(a1: number, a2: number, b1: number, b2: number): number {
  return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

// ─── URLs ──────────────────────────────────────────────────────────────────────────────────────

/** Public suffixes with two labels that matter for "same site" checks. Not exhaustive on purpose. */
const TWO_LABEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'ne.jp', 'or.jp',
  'com.br', 'net.br', 'org.br', 'com.mx', 'org.mx', 'gob.mx', 'com.ar', 'gob.ar', 'com.co', 'gov.co', 'com.pe',
  'gob.pe', 'com.ni', 'gob.ni', 'org.ni', 'edu.ni', 'com.ve', 'com.ec', 'com.gt', 'com.sv', 'com.hn', 'co.cr',
  'com.pa', 'com.do', 'com.uy', 'com.py', 'com.bo', 'com.es', 'com.cn', 'com.hk', 'com.tw', 'co.in',
  'co.za', 'com.tr', 'github.io', 'netlify.app', 'vercel.app', 'pages.dev', 'web.app', 'firebaseapp.com',
  'herokuapp.com', 'azurewebsites.net', 'cloudfront.net', 'blogspot.com',
]);

export function parseUrl(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** Registrable domain ("site"), approximated: `cdn.shop.example.co.uk` → `example.co.uk`. */
export function siteOf(url: string): string {
  const parsed = parseUrl(url);
  if (!parsed) return url;
  const host = parsed.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(':') || host === 'localhost') return host;
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const lastTwo = labels.slice(-2).join('.');
  if (TWO_LABEL_SUFFIXES.has(lastTwo)) return labels.slice(-3).join('.');
  return lastTwo;
}

/** Short, readable name for a resource: last path segment (with query hint) or host. */
export function shortName(url: string, max = 48): string {
  const parsed = parseUrl(url);
  if (!parsed) return truncate(url, max);
  if (parsed.protocol === 'data:') return 'data: URI';
  const segments = parsed.pathname.split('/').filter(Boolean);
  let name = segments.length ? decodeSafe(segments[segments.length - 1]!) : parsed.hostname;
  if (segments.length === 0 && parsed.search) name += parsed.search;
  return truncate(name, max);
}

/** Path + query relative to the page when same origin, else host + path. */
export function displayUrl(url: string, pageUrl?: string, max = 80): string {
  const parsed = parseUrl(url);
  if (!parsed) return truncate(url, max);
  if (parsed.protocol === 'data:') return 'data: URI';
  const page = pageUrl ? parseUrl(pageUrl) : undefined;
  const path = decodeSafe(parsed.pathname + parsed.search);
  return truncate(page && page.origin === parsed.origin ? path : parsed.host + path, max);
}

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
}

/** File extension of a URL path, lower case, without the dot. */
export function extensionOf(url: string): string {
  const parsed = parseUrl(url);
  const path = parsed ? parsed.pathname : url;
  const match = /\.([a-z0-9]{1,5})$/i.exec(path);
  return match ? match[1]!.toLowerCase() : '';
}

// ─── Resources ─────────────────────────────────────────────────────────────────────────────────

export function bytesOf(resource: Resource): number {
  return resource.transferSize ?? resource.resourceSize ?? 0;
}

export function isApiRequest(resource: Resource): boolean {
  return resource.type === 'fetch' || resource.type === 'xhr';
}

export function imageFormat(resource: Pick<Resource, 'url' | 'mimeType'>): string {
  const mime = resource.mimeType?.toLowerCase() ?? '';
  const fromMime = /image\/(x-)?([a-z0-9+.-]+)/.exec(mime)?.[2];
  const format = fromMime ?? extensionOf(resource.url);
  if (format === 'jpg' || format === 'pjpeg') return 'jpeg';
  if (format === 'svg+xml') return 'svg';
  return format;
}

const TEXT_MIME = /^(text\/|application\/(javascript|x-javascript|json|ld\+json|xml|manifest\+json)|image\/svg\+xml)/i;

export function isTextResource(resource: Resource): boolean {
  if (resource.mimeType && TEXT_MIME.test(resource.mimeType)) return true;
  return ['document', 'script', 'stylesheet'].includes(resource.type);
}

// ─── Formatting ────────────────────────────────────────────────────────────────────────────────

export function formatMs(ms: number, lang: Lang = 'en'): string {
  if (!Number.isFinite(ms)) return '—';
  if (Math.abs(ms) >= 1000) return `${formatNumber(ms / 1000, 1, lang)} s`;
  return `${Math.round(ms)} ms`;
}

export function formatBytes(bytes: number, lang: Lang = 'en'): string {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes >= 1_000_000) return `${formatNumber(bytes / 1_000_000, 1, lang)} MB`;
  if (bytes >= 1000) return `${Math.round(bytes / 1000)} KB`;
  return `${Math.round(bytes)} B`;
}

export function formatNumber(value: number, digits: number, lang: Lang = 'en'): string {
  const fixed = value.toFixed(digits);
  return lang === 'es' ? fixed.replace('.', ',') : fixed;
}

export function formatPercent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

export function formatMetric(metric: MetricId, value: number, lang: Lang = 'en'): string {
  return metric === 'cls' ? formatNumber(value, 2, lang) : formatMs(value, lang);
}
