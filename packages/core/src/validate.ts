// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Small validators shared by the importers and the snapshot normalizer. Inputs are untrusted. */
import type { InitiatorType, Priority, ResourceType } from './types.js';
import { isFiniteNumber } from './util.js';

export const TYPES = new Set<ResourceType>(['document', 'script', 'stylesheet', 'image', 'font', 'fetch', 'xhr', 'media', 'other']);
export const INITIATORS = new Set<InitiatorType>(['parser', 'script', 'preload', 'stylesheet', 'redirect', 'other']);
const PRIORITIES: Record<string, Priority> = {
  veryhigh: 'VeryHigh',
  highest: 'VeryHigh',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  lowest: 'VeryLow',
  verylow: 'VeryLow',
};

export function normalizePriority(value: unknown): Priority | undefined {
  return typeof value === 'string' ? PRIORITIES[value.replace(/[\s_-]/g, '').toLowerCase()] : undefined;
}

/** Resource type from a browser hint, the MIME type or the extension. */
export function inferType(hint: unknown, mimeType?: string, url = ''): ResourceType {
  const h = typeof hint === 'string' ? hint.toLowerCase() : '';
  if (TYPES.has(h as ResourceType)) return h as ResourceType;
  if (h === 'xmlhttprequest') return 'xhr';
  if (h === 'eventsource' || h === 'websocket' || h === 'ping' || h === 'beacon') return 'other';
  if (h === 'texttrack' || h === 'manifest') return 'other';
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.includes('html')) return 'document';
  if (mime.includes('javascript') || mime.includes('ecmascript')) return 'script';
  if (mime.includes('css')) return 'stylesheet';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('font/') || mime.includes('woff') || mime.includes('opentype') || mime.includes('truetype')) return 'font';
  if (mime.startsWith('video/') || mime.startsWith('audio/')) return 'media';
  if (mime.includes('json')) return 'fetch';
  const ext = /\.([a-z0-9]{1,5})(?:[?#]|$)/i.exec(url)?.[1]?.toLowerCase() ?? '';
  if (['js', 'mjs'].includes(ext)) return 'script';
  if (ext === 'css') return 'stylesheet';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp'].includes(ext)) return 'image';
  if (['woff', 'woff2', 'ttf', 'otf', 'eot'].includes(ext)) return 'font';
  if (['mp4', 'webm', 'mp3', 'ogg'].includes(ext)) return 'media';
  return 'other';
}

// ─── small validators ──────────────────────────────────────────────────────────────────────────

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Bounded string without control characters. Evidence comes from arbitrary web pages: a URL or selector
 * with escape sequences must not be able to rewrite the terminal or break a report.
 */
export function str(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  return clean.length > max ? clean.slice(0, max) : clean;
}

export function num(value: unknown): number | undefined {
  return isFiniteNumber(value) ? value : undefined;
}

export function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}
