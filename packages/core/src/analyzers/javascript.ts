// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** JavaScript causes: main-thread blocking by first-party scripts, unused code, duplicated libraries. */
import type { PhaseSpan } from '../derive.js';
import { tr } from '../i18n.js';
import type { Analyzer, AnalyzerContext, Finding, LongTask, Resource } from '../types.js';
import { bytesOf, overlap, shortName, siteOf, sum } from '../util.js';
import { beforeLoad, bytes, effect, effects, gateSaving, keyOf, ms, name, phase } from './helpers.js';

/** Milliseconds of `tasks` inside `span`, split by script URL ('' = unattributed). */
export function taskTimeIn(tasks: readonly LongTask[], span: PhaseSpan | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!span) return out;
  for (const task of tasks) {
    const inside = overlap(task.start, task.start + task.duration, span.start, span.end);
    if (inside <= 0) continue;
    const attributed = sum(task.attribution.map((a) => a.duration));
    if (attributed <= 0) {
      out.set('', (out.get('') ?? 0) + inside);
      continue;
    }
    for (const a of task.attribution) out.set(a.url, (out.get(a.url) ?? 0) + (inside * a.duration) / attributed);
  }
  return out;
}

function isFirstParty(ctx: AnalyzerContext, url: string): boolean {
  return siteOf(url) === ctx.derived.pageSite;
}

export const mainThreadBlocking: Analyzer = {
  id: 'main-thread-blocking',
  analyze(ctx) {
    const { lang } = ctx;
    if (!ctx.snapshot.hasMainThreadData) return [];
    const tasks = ctx.snapshot.longTasks ?? [];
    const inRender = taskTimeIn(ctx.derived.blockingTasks, phase(ctx, 'lcp.renderDelay'));
    const inFcp = taskTimeIn(tasks, phase(ctx, 'fcp.renderBlocking'));
    const findings: Finding[] = [];
    const mechanism = tr(
      lang,
      'While a long task runs the browser cannot paint or respond to input.',
      'Mientras corre una tarea larga el navegador no puede pintar ni responder a la interacción.',
    );
    for (const [url, time] of ctx.derived.scriptTime) {
      if (!isFirstParty(ctx, url) || time.blocking < 50) continue;
      const resource = ctx.snapshot.resources.find((r) => r.url === url);
      const taskCount = tasks.filter((t) => t.attribution.some((a) => a.url === url)).length;
      const label = resource ? name(ctx, resource, 50) : shortName(url);
      findings.push({
        id: `main-thread-blocking:${url}`,
        ruleId: 'main-thread-blocking',
        category: 'javascript',
        title: tr(lang, `Main-thread blocking: ${label} (${ms(ctx, time.total)} in long tasks)`, `Hilo principal bloqueado: ${label} (${ms(ctx, time.total)} en tareas largas)`),
        explanation: tr(
          lang,
          `${label} ran ${ms(ctx, time.total)} of JavaScript in ${taskCount} long task(s). ${ms(ctx, time.blocking)} of it blocked the page (time beyond 50 ms per task), when it could not paint or react to taps.`,
          `${label} ejecutó ${ms(ctx, time.total)} de JavaScript en ${taskCount} tarea(s) larga(s). ${ms(ctx, time.blocking)} bloquearon la página (tiempo por encima de 50 ms por tarea), cuando no podía pintar ni reaccionar a toques.`,
        ),
        evidence: [
          { label: tr(lang, 'Script time in long tasks', 'Tiempo de script en tareas largas'), value: ms(ctx, time.total), ...(resource ? { resourceId: resource.id } : {}) },
          { label: tr(lang, 'Blocking time', 'Tiempo de bloqueo'), value: ms(ctx, time.blocking) },
          { label: tr(lang, 'Long tasks', 'Tareas largas'), value: String(taskCount) },
          ...(resource ? [{ label: tr(lang, 'Size', 'Tamaño'), value: bytes(ctx, bytesOf(resource)) }] : []),
        ],
        effects: effects(
          effect(ctx, 'tbt.mainThread', time.blocking, mechanism),
          effect(ctx, 'lcp.renderDelay', inRender.get(url) ?? 0, mechanism, 20),
          effect(ctx, 'fcp.renderBlocking', inFcp.get(url) ?? 0, mechanism, 20),
        ),
        confidence: 0.75,
        investigation: [
          tr(lang, `Record a profile (DevTools → Performance) and look at the heaviest functions of ${label}.`, `Graba un perfil (DevTools → Performance) y busca las funciones más pesadas de ${label}.`),
          tr(lang, 'Split long tasks (yield with scheduler.yield() or setTimeout) or move work to a Web Worker.', 'Divide las tareas largas (cede con scheduler.yield() o setTimeout) o mueve trabajo a un Web Worker.'),
          tr(lang, 'Defer initialization that is not needed for the first screen.', 'Aplaza la inicialización que no se necesita para la primera pantalla.'),
          tr(lang, 'Compare TBT before and after with the same CPU throttling.', 'Compara el TBT antes y después con el mismo freno de CPU.'),
        ],
        resources: resource ? [resource.id] : [],
      });
    }
    // Long tasks nobody claimed (HTML parsing, style/layout, or scripts without attribution).
    const unattributed = ctx.derived.blockingTasks.filter((t) => t.attribution.length === 0);
    const blocking = sum(unattributed.map((t) => t.duration - 50));
    if (blocking >= 100) {
      findings.push({
        id: 'main-thread-blocking:unattributed',
        ruleId: 'main-thread-blocking',
        category: 'rendering',
        title: tr(lang, `Long tasks without a known script: ${ms(ctx, sum(unattributed.map((t) => t.duration)))}`, `Tareas largas sin script conocido: ${ms(ctx, sum(unattributed.map((t) => t.duration)))}`),
        explanation: tr(
          lang,
          `${unattributed.length} long task(s) could not be tied to a script. They are usually HTML parsing, style recalculation, layout or inline scripts.`,
          `${unattributed.length} tarea(s) larga(s) no se pudieron atribuir a un script. Suelen ser análisis del HTML, recálculo de estilos, diseño o scripts en línea.`,
        ),
        evidence: unattributed.slice(0, 6).map((t) => ({ label: ms(ctx, t.start), value: ms(ctx, t.duration) })),
        effects: effects(
          effect(ctx, 'tbt.mainThread', blocking, mechanism),
          effect(ctx, 'lcp.renderDelay', inRender.get('') ?? 0, mechanism, 20),
        ),
        confidence: 0.35,
        investigation: [
          tr(lang, 'Record a DevTools Performance profile and check the "Bottom-up" tab for these time ranges.', 'Graba un perfil de rendimiento en DevTools y revisa la pestaña "Bottom-up" en esos rangos de tiempo.'),
        ],
      });
    }
    return findings.filter((f) => f.effects.length);
  },
};

export const unusedJavaScript: Analyzer = {
  id: 'unused-javascript',
  analyze(ctx) {
    const { lang } = ctx;
    const findings: Finding[] = [];
    const lcp = ctx.derived.lcp;
    for (const r of ctx.snapshot.resources) {
      if (r.type !== 'script' || !r.unusedBytes || r.thirdParty) continue;
      const decoded = r.resourceSize ?? r.transferSize ?? 0;
      if (decoded <= 0) continue;
      const ratio = Math.min(1, r.unusedBytes / decoded);
      if (r.unusedBytes < 20_000 || ratio < 0.3) continue;
      const unusedTransfer = r.unusedBytes * (r.transferSize && r.resourceSize ? r.transferSize / r.resourceSize : 1);
      const downloadMs = ctx.derived.msForBytes(unusedTransfer, r);
      const blocking = r.renderBlocking === 'yes' || r.renderBlocking === 'probable';
      const beforeLcp = lcp !== undefined && r.endTime < lcp;
      const mechanism = blocking
        ? tr(lang, 'The unused part of a blocking script is downloaded and parsed before the first paint.', 'La parte sin usar de un script bloqueante se descarga y analiza antes del primer pintado.')
        : tr(lang, 'Unused code still costs download, parse and compile time and competes for bandwidth.', 'El código sin usar igual cuesta descarga, análisis y compilación, y compite por el ancho de banda.');
      const label = name(ctx, r, 40);
      findings.push({
        id: `unused-javascript:${keyOf(r)}`,
        ruleId: 'unused-javascript',
        category: 'javascript',
        title: tr(lang, `Unused JavaScript: ${label} (${bytes(ctx, r.unusedBytes)} of ${bytes(ctx, decoded)})`, `JavaScript sin usar: ${label} (${bytes(ctx, r.unusedBytes)} de ${bytes(ctx, decoded)})`),
        explanation: tr(
          lang,
          `${Math.round(ratio * 100)}% of ${label} never ran during the load. Large unused parts usually mean dependencies or features that are not needed on this page${blocking ? ', and this script blocks rendering' : ''}.`,
          `El ${Math.round(ratio * 100)}% de ${label} nunca se ejecutó durante la carga. Partes grandes sin usar suelen ser dependencias o funciones que esta página no necesita${blocking ? ', y este script bloquea el renderizado' : ''}.`,
        ),
        evidence: [
          { label: tr(lang, 'Unused', 'Sin usar'), value: `${bytes(ctx, r.unusedBytes)} (${Math.round(ratio * 100)}%)`, resourceId: r.id },
          { label: tr(lang, 'Transferred', 'Transferido'), value: bytes(ctx, r.transferSize ?? decoded) },
          { label: tr(lang, 'Render-blocking', 'Bloquea el render'), value: blocking ? tr(lang, 'yes', 'sí') : 'no' },
        ],
        effects: effects(
          // A blocking script that shrinks only helps if it was the last thing the first paint waited for.
          blocking ? effect(ctx, 'fcp.renderBlocking', gateSaving(ctx, 'fcp.renderBlocking', new Map([[r.id, r.endTime - downloadMs]])), mechanism) : undefined,
          blocking ? effect(ctx, 'lcp.renderDelay', gateSaving(ctx, 'lcp.renderDelay', new Map([[r.id, r.endTime - downloadMs]])), mechanism, 20) : undefined,
          !blocking && beforeLcp && ctx.derived.lcpResource ? effect(ctx, 'lcp.loadDuration', downloadMs * 0.3, mechanism, 30) : undefined,
          effect(ctx, 'load.network', beforeLoad(ctx, r) ? downloadMs : 0, mechanism),
        ),
        confidence: 0.6,
        investigation: [
          tr(lang, 'Open DevTools → Coverage to see which functions are unused.', 'Abre DevTools → Coverage para ver qué funciones no se usan.'),
          tr(lang, 'Analyze the bundle (e.g. source-map-explorer) to find unused dependencies; remove them or load them on demand with import().', 'Analiza el bundle (p. ej. source-map-explorer) para encontrar dependencias sin uso; quítalas o cárgalas bajo demanda con import().'),
          tr(lang, 'Compare transfer size and TBT before and after.', 'Compara el tamaño transferido y el TBT antes y después.'),
        ],
        resources: [r.id],
      });
    }
    return findings.filter((f) => f.effects.length);
  },
};

/** Same library loaded twice (different URLs or versions). */
export const duplicateJavaScript: Analyzer = {
  id: 'duplicate-javascript',
  analyze(ctx) {
    const { lang } = ctx;
    const groups = new Map<string, Resource[]>();
    for (const r of ctx.snapshot.resources) {
      if (r.type !== 'script' || r.failed) continue;
      const key = libraryKey(r.url);
      if (!key) continue;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const findings: Finding[] = [];
    for (const [key, list] of groups) {
      const urls = new Set(list.map((r) => r.url));
      if (urls.size < 2) continue;
      const extra = list.slice().sort((a, b) => bytesOf(b) - bytesOf(a)).slice(1);
      const wasted = sum(extra.map(bytesOf));
      if (wasted < 10_000) continue;
      const mechanism = tr(lang, 'The same code is downloaded, parsed and executed twice.', 'El mismo código se descarga, analiza y ejecuta dos veces.');
      findings.push({
        id: `duplicate-javascript:${key}`,
        ruleId: 'duplicate-javascript',
        category: 'javascript',
        title: tr(lang, `Library loaded ${urls.size} times: ${key}`, `Librería cargada ${urls.size} veces: ${key}`),
        explanation: tr(
          lang,
          `${key} is loaded from ${urls.size} different URLs (different versions or copies). The extra copies add ${bytes(ctx, wasted)}.`,
          `${key} se carga desde ${urls.size} URLs distintas (versiones o copias diferentes). Las copias extra suman ${bytes(ctx, wasted)}.`,
        ),
        evidence: list.map((r) => ({ label: name(ctx, r, 60), value: bytes(ctx, bytesOf(r)), resourceId: r.id })),
        effects: effects(effect(ctx, 'load.network', extra.every((r) => beforeLoad(ctx, r)) ? ctx.derived.msForBytes(wasted) : 0, mechanism)),
        confidence: 0.5,
        investigation: [
          tr(lang, 'Search the code and tag manager for every place that includes this library and keep one version.', 'Busca en el código y en el gestor de etiquetas cada lugar que incluye esta librería y deja una sola versión.'),
        ],
        resources: list.map((r) => r.id),
      });
    }
    return findings;
  },
};

/** "jquery-3.6.0.min.js" → "jquery"; hashed bundles ("app.3f9a1c.js") are ignored. */
export function libraryKey(url: string): string | undefined {
  const file = shortName(url, 200).toLowerCase();
  const base = file.replace(/\?.*$/, '').replace(/\.js$/, '').replace(/\.min$/, '').replace(/\.(prod|production|umd|bundle)$/, '');
  const known = /^(jquery|lodash|underscore|moment|react|react-dom|vue|angular|bootstrap|swiper|slick|gsap|three|chart|axios|core-js|polyfill)\b/.exec(base);
  if (!known) return undefined;
  return known[1];
}
