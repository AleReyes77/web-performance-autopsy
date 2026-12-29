// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** perf-autopsy command line. `run()` is pure (I/O injected) so it can be tested without a terminal. */
import { closeSync, fstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  analyze,
  BUILT_IN_ANALYZERS,
  checkBudget,
  compareReports,
  comparisonToMarkdown,
  comparisonToText,
  detectFormat,
  parseBudget,
  parseLang,
  toHtml,
  toMarkdown,
  toSnapshot,
  toText,
  VERSION,
  type AutopsyPlugin,
  type AutopsyReport,
  type Lang,
  type PageSnapshot,
} from '@web-performance-autopsy/core';
import { assertCollectableUrl, collect, isDevicePreset, isNetworkPreset, type CollectOptions } from '@web-performance-autopsy/collector';
import { bool, int, list, parseArgs, str, UsageError, type FlagSpec } from './args.js';
import { loadPlugins, pluginSpecifiers } from './plugins.js';

export interface Io {
  stdout(text: string): void;
  stderr(text: string): void;
  env: NodeJS.ProcessEnv;
  cwd: string;
  isTTY: boolean;
  columns: number;
  /** Injected in tests to avoid launching a browser. */
  collect?: (url: string, options: CollectOptions) => Promise<PageSnapshot>;
}

export const EXIT = { ok: 0, budget: 1, usage: 2, collect: 3 } as const;
const MAX_INPUT_BYTES = 512 * 1024 * 1024;
const FORMATS = ['text', 'json', 'md', 'html'] as const;
type Format = (typeof FORMATS)[number];

const COMMON: Record<string, FlagSpec> = {
  lang: { value: true },
  format: { value: true, alias: 'f' },
  out: { value: true, alias: 'o' },
  color: {},
  help: { alias: 'h' },
};

const COLLECT_FLAGS: Record<string, FlagSpec> = {
  device: { value: true },
  network: { value: true },
  cpu: { value: true },
  runs: { value: true },
  timeout: { value: true },
  browser: { value: true },
  'no-sandbox': {},
};

const ANALYZE_FLAGS: Record<string, FlagSpec> = {
  ...COMMON,
  ...COLLECT_FLAGS,
  plugin: { value: true, multiple: true },
  disable: { value: true, multiple: true },
  budget: { value: true },
  'save-snapshot': { value: true },
  verbose: { alias: 'v' },
  waterfall: { value: true },
};

export async function run(argv: string[], io: Io): Promise<number> {
  const [command, ...rest] = argv;
  const langIndex = argv.indexOf('--lang');
  const langFlag = langIndex >= 0 ? argv[langIndex + 1] : argv.find((a) => a.startsWith('--lang='))?.slice(7);
  try {
    switch (command) {
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        io.stdout(help(langOf(langFlag, io)));
        return EXIT.ok;
      case 'version':
      case '--version':
        io.stdout(`perf-autopsy ${VERSION}\n`);
        return EXIT.ok;
      case 'analyze':
        return await analyzeCommand(rest, io);
      case 'collect':
        return await collectCommand(rest, io);
      case 'compare':
        return await compareCommand(rest, io);
      case 'rules':
        io.stdout(`${BUILT_IN_ANALYZERS.map((a) => a.id).join('\n')}\n`);
        return EXIT.ok;
      default:
        // `perf-autopsy https://example.com` is a shortcut for analyze.
        if (command.startsWith('http://') || command.startsWith('https://') || /\.(json|har)$/i.test(command)) {
          return await analyzeCommand(argv, io);
        }
        throw new UsageError(`Unknown command "${command}". Run perf-autopsy --help.`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`perf-autopsy: ${message}\n`);
    if (error instanceof UsageError) return EXIT.usage;
    const name = error instanceof Error ? error.name : '';
    if (['CollectError', 'BrowserNotFoundError', 'CdpError'].includes(name)) return EXIT.collect;
    return EXIT.usage;
  }
}

function langOf(flag: string | undefined, io: Io): Lang {
  return parseLang(flag) ?? parseLang(io.env.AUTOPSY_LANG) ?? 'en';
}

function formatOf(flag: string | undefined, out: string | undefined): Format {
  if (flag) {
    if (!(FORMATS as readonly string[]).includes(flag)) throw new UsageError(`--format must be one of: ${FORMATS.join(', ')}.`);
    return flag as Format;
  }
  if (out?.endsWith('.html')) return 'html';
  if (out?.endsWith('.md')) return 'md';
  if (out?.endsWith('.json')) return 'json';
  return 'text';
}

function collectOptions(flags: Record<string, string | boolean | string[]>, io: Io): CollectOptions {
  const device = str(flags, 'device');
  if (device !== undefined && !isDevicePreset(device)) throw new UsageError('--device must be mobile or desktop.');
  const network = str(flags, 'network');
  if (network !== undefined && !isNetworkPreset(network)) throw new UsageError('--network must be slow4g, fast4g, cable or none.');
  const timeout = int(flags, 'timeout', 5, 600);
  const cpu = int(flags, 'cpu', 1, 20);
  const runs = int(flags, 'runs', 1, 9);
  const browser = str(flags, 'browser');
  return {
    ...(device !== undefined && isDevicePreset(device) ? { device } : {}),
    ...(network !== undefined && isNetworkPreset(network) ? { network } : {}),
    ...(cpu !== undefined ? { cpuSlowdown: cpu } : {}),
    ...(runs !== undefined ? { runs } : {}),
    ...(timeout !== undefined ? { loadTimeoutMs: timeout * 1000 } : {}),
    ...(browser ? { executablePath: browser } : {}),
    noSandbox: bool(flags, 'no-sandbox') === true || io.env.AUTOPSY_NO_SANDBOX === '1',
    onProgress: (message) => io.stderr(`${message}\n`),
  };
}

function isUrl(target: string): boolean {
  return /^https?:\/\//i.test(target);
}

function readJson(path: string, io: Io): unknown {
  const full = resolve(io.cwd, path);
  let fd: number;
  try {
    fd = openSync(full, 'r');
  } catch {
    throw new UsageError(`File not found: ${path}`);
  }
  // Measure and read through the same descriptor, so the file cannot be swapped in between.
  let text: string;
  try {
    if (fstatSync(fd).size > MAX_INPUT_BYTES) throw new UsageError(`${path} is larger than ${MAX_INPUT_BYTES / 1024 / 1024} MB.`);
    text = readFileSync(fd, 'utf8').replace(/^﻿/, '');
  } finally {
    closeSync(fd);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${path} is not valid JSON.`);
  }
}

async function snapshotFor(target: string, flags: Parsed['flags'], io: Io): Promise<PageSnapshot> {
  if (isUrl(target)) {
    const url = assertCollectableUrl(target);
    return (io.collect ?? collect)(url, collectOptions(flags, io));
  }
  try {
    return toSnapshot(readJson(target, io));
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`${target}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

type Parsed = ReturnType<typeof parseArgs>;

function emit(text: string, out: string | undefined, io: Io): void {
  if (out) {
    writeFileSync(resolve(io.cwd, out), text);
    io.stderr(`Written: ${out}\n`);
  } else {
    io.stdout(text.endsWith('\n') ? text : `${text}\n`);
  }
}

async function analyzeCommand(argv: string[], io: Io): Promise<number> {
  const { positionals, flags } = parseArgs(argv, ANALYZE_FLAGS);
  if (flags.help) {
    io.stdout(help(langOf(str(flags, 'lang'), io)));
    return EXIT.ok;
  }
  const target = positionals[0];
  if (!target || positionals.length > 1) throw new UsageError('Usage: perf-autopsy analyze <url | snapshot.json | file.har | lighthouse.json> [options]');
  const lang = langOf(str(flags, 'lang'), io);
  const out = str(flags, 'out');
  const format = formatOf(str(flags, 'format'), out);
  const budget = str(flags, 'budget') ? parseBudget(str(flags, 'budget')!) : undefined;
  const plugins: AutopsyPlugin[] = await loadPlugins(pluginSpecifiers(list(flags, 'plugin'), io.env), io.cwd);

  const snapshot = await snapshotFor(target, flags, io);
  const saveSnapshot = str(flags, 'save-snapshot');
  if (saveSnapshot) {
    writeFileSync(resolve(io.cwd, saveSnapshot), `${JSON.stringify(snapshot, null, 2)}\n`);
    io.stderr(`Snapshot saved: ${saveSnapshot}\n`);
  }
  const report = analyze(snapshot, { lang, plugins, disabledRules: list(flags, 'disable').flatMap((d) => d.split(',')) });
  const waterfall = int(flags, 'waterfall', 0, 500);
  emit(render(report, format, io, flags, waterfall), out, io);

  if (budget) {
    const result = checkBudget(report, budget);
    for (const r of result.results) {
      io.stderr(`budget ${r.metric}: ${r.value ?? 'not measured'} / ${r.limit} → ${r.passed ? 'ok' : 'FAILED'}\n`);
    }
    if (!result.passed) return EXIT.budget;
  }
  return EXIT.ok;
}

function render(report: AutopsyReport, format: Format, io: Io, flags: Parsed['flags'], waterfall?: number): string {
  switch (format) {
    case 'json':
      return `${JSON.stringify(report, null, 2)}\n`;
    case 'md':
      return toMarkdown(report);
    case 'html':
      return toHtml(report);
    default:
      return toText(report, {
        color: (bool(flags, 'color') ?? (io.isTTY && !io.env.NO_COLOR)) && !str(flags, 'out'),
        width: io.columns,
        verbose: bool(flags, 'verbose') === true,
        ...(waterfall !== undefined ? { waterfallRows: waterfall } : {}),
      });
  }
}

async function collectCommand(argv: string[], io: Io): Promise<number> {
  const { positionals, flags } = parseArgs(argv, { ...COLLECT_FLAGS, out: { value: true, alias: 'o' }, help: { alias: 'h' } });
  if (flags.help) {
    io.stdout(help(langOf(undefined, io)));
    return EXIT.ok;
  }
  const target = positionals[0];
  if (!target || !isUrl(target)) throw new UsageError('Usage: perf-autopsy collect <url> --out snapshot.json');
  const snapshot = await (io.collect ?? collect)(assertCollectableUrl(target), collectOptions(flags, io));
  emit(`${JSON.stringify(snapshot, null, 2)}\n`, str(flags, 'out'), io);
  return EXIT.ok;
}

async function compareCommand(argv: string[], io: Io): Promise<number> {
  const { positionals, flags } = parseArgs(argv, { ...COMMON, plugin: { value: true, multiple: true } });
  if (flags.help) {
    io.stdout(help(langOf(str(flags, 'lang'), io)));
    return EXIT.ok;
  }
  if (positionals.length !== 2) throw new UsageError('Usage: perf-autopsy compare <before> <after>  (snapshot, HAR, Lighthouse or report JSON files)');
  const lang = langOf(str(flags, 'lang'), io);
  const plugins = await loadPlugins(pluginSpecifiers(list(flags, 'plugin'), io.env), io.cwd);
  const reportOf = (path: string): AutopsyReport => {
    const json = readJson(path, io);
    if (detectFormat(json) === 'report') return json as AutopsyReport;
    try {
      return analyze(toSnapshot(json), { lang, plugins });
    } catch (error) {
      throw new UsageError(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const comparison = compareReports(reportOf(positionals[0]!), reportOf(positionals[1]!), lang);
  const out = str(flags, 'out');
  const format = formatOf(str(flags, 'format'), out);
  const text =
    format === 'json'
      ? `${JSON.stringify(comparison, null, 2)}\n`
      : format === 'md' || format === 'html'
        ? comparisonToMarkdown(comparison)
        : comparisonToText(comparison, { color: (bool(flags, 'color') ?? (io.isTTY && !io.env.NO_COLOR)) && !out, width: io.columns });
  emit(text, out, io);
  return EXIT.ok;
}

export function help(lang: Lang): string {
  if (lang === 'es') {
    return `perf-autopsy ${VERSION} — descubre por qué una página es lenta y explica la causa real.

Uso:
  perf-autopsy analyze <url | snapshot.json | archivo.har | lighthouse.json> [opciones]
  perf-autopsy collect <url> --out snapshot.json [opciones de medición]
  perf-autopsy compare <antes> <después> [--format text|md|json]
  perf-autopsy rules | --version | --help

Salida:
  -f, --format text|json|md|html   Formato del informe (por defecto text, o según la extensión de --out)
  -o, --out <archivo>              Escribe el informe en un archivo
      --lang en|es                 Idioma del informe (o variable AUTOPSY_LANG)
  -v, --verbose                    Muestra evidencia de los cuellos de botella secundarios
      --waterfall <n>              Filas de la cascada en texto (0 la oculta)
      --save-snapshot <archivo>    Guarda la evidencia recolectada para analizarla o compararla después
      --budget lcp=2500,cls=0.1    Falla (código 1) si una métrica supera su límite (para CI)
      --plugin <módulo>            Carga un plugin (se puede repetir; o AUTOPSY_PLUGINS)
      --disable <regla>            Desactiva reglas (ver perf-autopsy rules)

Medición en vivo (cuando el objetivo es una URL):
      --device mobile|desktop      Dispositivo emulado (por defecto mobile)
      --network slow4g|fast4g|cable|none
      --cpu <n>                    Freno de CPU (por defecto 4 en móvil, 1 en escritorio)
      --runs <n>                   Corridas; se usa la mediana (1–9)
      --timeout <s>                Tiempo máximo de carga por corrida
      --browser <ruta>             Chrome/Edge a usar (o AUTOPSY_BROWSER)

Códigos de salida: 0 bien · 1 presupuesto superado · 2 uso o entrada inválida · 3 fallo al medir
`;
  }
  return `perf-autopsy ${VERSION} — finds out why a web page is slow and explains the real cause.

Usage:
  perf-autopsy analyze <url | snapshot.json | file.har | lighthouse.json> [options]
  perf-autopsy collect <url> --out snapshot.json [collection options]
  perf-autopsy compare <before> <after> [--format text|md|json]
  perf-autopsy rules | --version | --help

Output:
  -f, --format text|json|md|html   Report format (default text, or from the --out extension)
  -o, --out <file>                 Write the report to a file
      --lang en|es                 Report language (or AUTOPSY_LANG)
  -v, --verbose                    Show evidence for secondary bottlenecks too
      --waterfall <n>              Rows of the text waterfall (0 hides it)
      --save-snapshot <file>       Keep the collected evidence to analyze or compare later
      --budget lcp=2500,cls=0.1    Exit with code 1 when a metric is over its limit (CI)
      --plugin <module>            Load a plugin (repeatable; or AUTOPSY_PLUGINS)
      --disable <rule>             Disable rules (see perf-autopsy rules)

Live collection (when the target is a URL):
      --device mobile|desktop      Emulated device (default mobile)
      --network slow4g|fast4g|cable|none
      --cpu <n>                    CPU slowdown (default 4 on mobile, 1 on desktop)
      --runs <n>                   Runs; the median run is analyzed (1–9)
      --timeout <s>                Max load time per run
      --browser <path>             Chrome/Edge executable (or AUTOPSY_BROWSER)

Exit codes: 0 ok · 1 budget exceeded · 2 usage or invalid input · 3 collection failed
`;
}
