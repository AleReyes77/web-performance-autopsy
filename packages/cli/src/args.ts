// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Tiny, strict argument parser: unknown flags are errors, not silently ignored. */

export class UsageError extends Error {
  override name = 'UsageError';
}

export interface FlagSpec {
  /** Flag takes a value (`--out file`); otherwise it is a boolean switch. */
  value?: boolean;
  /** Can be given several times (values are collected). */
  multiple?: boolean;
  alias?: string;
}

export interface Parsed {
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

export function parseArgs(argv: string[], spec: Record<string, FlagSpec>): Parsed {
  const positionals: string[] = [];
  const flags: Parsed['flags'] = {};
  const aliases = new Map(Object.entries(spec).flatMap(([name, s]) => (s.alias ? [[s.alias, name] as const] : [])));
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    let name: string;
    let inline: string | undefined;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      inline = eq === -1 ? undefined : arg.slice(eq + 1);
    } else {
      name = aliases.get(arg.slice(1)) ?? arg.slice(1);
    }
    let negated = false;
    if (!spec[name] && name.startsWith('no-') && spec[name.slice(3)] && !spec[name.slice(3)]!.value) {
      name = name.slice(3);
      negated = true;
    }
    const s = spec[name];
    if (!s) throw new UsageError(`Unknown option: ${arg}`);
    if (!s.value) {
      if (inline !== undefined) throw new UsageError(`Option --${name} does not take a value.`);
      flags[name] = !negated;
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined || (inline === undefined && value.startsWith('--'))) throw new UsageError(`Option --${name} needs a value.`);
    if (s.multiple) flags[name] = [...((flags[name] as string[] | undefined) ?? []), value];
    else flags[name] = value;
  }
  return { positionals, flags };
}

export function str(flags: Parsed['flags'], name: string): string | undefined {
  const v = flags[name];
  return typeof v === 'string' ? v : undefined;
}

export function list(flags: Parsed['flags'], name: string): string[] {
  const v = flags[name];
  return Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
}

export function bool(flags: Parsed['flags'], name: string): boolean | undefined {
  const v = flags[name];
  return typeof v === 'boolean' ? v : undefined;
}

export function int(flags: Parsed['flags'], name: string, min: number, max: number): number | undefined {
  const v = str(flags, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new UsageError(`--${name} must be a number between ${min} and ${max}.`);
  return n;
}
