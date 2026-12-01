// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * JavaScript coverage from V8 block coverage (Profiler.takePreciseCoverage). Ranges are nested: the
 * innermost range that covers a character decides whether it ran. We sweep the range boundaries with a
 * stack and count the characters whose innermost range has count 0.
 */

export interface CoverageRange {
  startOffset: number;
  endOffset: number;
  count: number;
}

export interface ScriptCoverage {
  url: string;
  functions: { ranges: CoverageRange[] }[];
}

export interface ScriptUsage {
  url: string;
  totalChars: number;
  unusedChars: number;
}

export function unusedChars(script: ScriptCoverage): ScriptUsage {
  const ranges = script.functions.flatMap((f) => f.ranges).filter((r) => r.endOffset > r.startOffset);
  if (!ranges.length) return { url: script.url, totalChars: 0, unusedChars: 0 };
  const totalChars = Math.max(...ranges.map((r) => r.endOffset));

  type Point = { offset: number; start: boolean; range: CoverageRange };
  const points: Point[] = [];
  for (const range of ranges) {
    points.push({ offset: range.startOffset, start: true, range });
    points.push({ offset: range.endOffset, start: false, range });
  }
  points.sort((a, b) => {
    if (a.offset !== b.offset) return a.offset - b.offset;
    if (a.start !== b.start) return a.start ? 1 : -1; // close ranges before opening new ones at the same offset
    const lenA = a.range.endOffset - a.range.startOffset;
    const lenB = b.range.endOffset - b.range.startOffset;
    return a.start ? lenB - lenA : lenA - lenB; // open outer first, close inner first
  });

  const stack: CoverageRange[] = [];
  let unused = 0;
  let last = 0;
  for (const point of points) {
    const top = stack[stack.length - 1];
    if (top && top.count === 0) unused += point.offset - last;
    last = point.offset;
    if (point.start) stack.push(point.range);
    else {
      const index = stack.lastIndexOf(point.range);
      if (index !== -1) stack.splice(index, 1);
    }
  }
  return { url: script.url, totalChars, unusedChars: Math.min(unused, totalChars) };
}

/** Aggregates coverage per URL (a URL can be evaluated more than once). */
export function usageByUrl(scripts: ScriptCoverage[]): Map<string, ScriptUsage> {
  const out = new Map<string, ScriptUsage>();
  for (const script of scripts) {
    if (!script.url || !/^https?:/.test(script.url)) continue;
    const usage = unusedChars(script);
    if (!usage.totalChars) continue;
    const prev = out.get(script.url);
    // Same file evaluated twice: keep the run that used the most code.
    if (!prev || usage.unusedChars / usage.totalChars < prev.unusedChars / prev.totalChars) out.set(script.url, usage);
  }
  return out;
}
