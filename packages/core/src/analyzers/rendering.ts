// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Rendering causes: render-blocking JavaScript and CSS, web fonts that hold the main text, DOM size. */
import { tr } from '../i18n.js';
import type { Analyzer, AnalyzerContext, Finding } from '../types.js';
import { bytesOf, sum } from '../util.js';
import { bytes, effect, effects, gateSaving, ms, name, phase } from './helpers.js';

function renderBlockingAnalyzer(type: 'script' | 'stylesheet'): Analyzer {
  const ruleId = type === 'script' ? 'render-blocking-js' : 'render-blocking-css';
  return {
    id: ruleId,
    analyze(ctx: AnalyzerContext): Finding[] {
      const { lang } = ctx;
      const all = ctx.derived.renderBlocking;
      const group = all.filter((r) => r.type === type);
      if (!group.length) return [];
      const total = sum(group.map(bytesOf));
      // Counterfactual: these files stop blocking; the phase then waits only for the others.
      const removed = new Map(group.map((r) => [r.id, -Infinity]));
      const fcpSaving = gateSaving(ctx, 'fcp.renderBlocking', removed);
      const lcpSaving = gateSaving(ctx, 'lcp.renderDelay', removed);
      const loadSaving = ctx.derived.fcp === undefined ? gateSaving(ctx, 'load.network', removed) : 0;
      const isJs = type === 'script';
      const mechanism = isJs
        ? tr(lang, 'The browser stops rendering until these scripts are downloaded and executed.', 'El navegador detiene el renderizado hasta descargar y ejecutar estos scripts.')
        : tr(lang, 'The browser does not paint until every stylesheet in the <head> has arrived.', 'El navegador no pinta hasta que llegan todas las hojas de estilo del <head>.');
      const sure = group.every((r) => r.renderBlocking === 'yes');
      const last = group.reduce((a, b) => (b.endTime > a.endTime ? b : a));
      const finding: Finding = {
        id: ruleId,
        ruleId,
        category: 'rendering',
        title: isJs
          ? tr(lang, `Blocking JavaScript: ${group.length} file(s), ${bytes(ctx, total)}`, `JavaScript bloqueante: ${group.length} archivo(s), ${bytes(ctx, total)}`)
          : tr(lang, `Render-blocking CSS: ${group.length} file(s), ${bytes(ctx, total)}`, `CSS que bloquea el render: ${group.length} archivo(s), ${bytes(ctx, total)}`),
        explanation: isJs
          ? tr(
              lang,
              `${group.length} script(s) in the <head> load without defer/async. Nothing is painted until they are downloaded and run; the last one (${name(ctx, last)}) finished at ${ms(ctx, last.endTime)}.`,
              `${group.length} script(s) del <head> cargan sin defer/async. No se pinta nada hasta descargarlos y ejecutarlos; el último (${name(ctx, last)}) terminó a los ${ms(ctx, last.endTime)}.`,
            )
          : tr(
              lang,
              `${group.length} stylesheet(s) must arrive before the first paint; the last one (${name(ctx, last)}) finished at ${ms(ctx, last.endTime)}.`,
              `${group.length} hoja(s) de estilo deben llegar antes del primer pintado; la última (${name(ctx, last)}) terminó a los ${ms(ctx, last.endTime)}.`,
            ),
        evidence: group
          .sort((a, b) => b.endTime - a.endTime)
          .slice(0, 8)
          .map((r) => ({
            label: name(ctx, r, 50),
            value: `${bytes(ctx, bytesOf(r))}, ${tr(lang, 'done at', 'listo a los')} ${ms(ctx, r.endTime)}${r.thirdParty ? tr(lang, ' (third party)', ' (tercero)') : ''}${r.unusedBytes ? `, ${bytes(ctx, r.unusedBytes)} ${tr(lang, 'unused', 'sin usar')}` : ''}`,
            resourceId: r.id,
          })),
        effects: effects(
          effect(ctx, 'fcp.renderBlocking', fcpSaving, mechanism),
          effect(ctx, 'lcp.renderDelay', lcpSaving, mechanism),
          effect(ctx, 'load.network', loadSaving, mechanism),
        ),
        confidence: sure ? 0.85 : 0.55,
        investigation: isJs
          ? [
              tr(lang, 'Add `defer` (or `async` for independent scripts) and check that the page still works.', 'Agrega `defer` (o `async` para scripts independientes) y comprueba que la página sigue funcionando.'),
              tr(lang, 'Split the code needed for the first screen from the rest (code splitting).', 'Separa el código necesario para la primera pantalla del resto (code splitting).'),
              tr(lang, 'Compare FCP and LCP before and after with `perf-autopsy compare`.', 'Compara FCP y LCP antes y después con `perf-autopsy compare`.'),
            ]
          : [
              tr(lang, 'Inline the critical CSS of the first screen and load the rest without blocking.', 'Incrusta el CSS crítico de la primera pantalla y carga el resto sin bloquear.'),
              tr(lang, 'Remove unused rules and avoid @import chains.', 'Elimina reglas sin uso y evita cadenas de @import.'),
              tr(lang, 'Compare FCP before and after with `perf-autopsy compare`.', 'Compara el FCP antes y después con `perf-autopsy compare`.'),
            ],
        resources: group.map((r) => r.id),
      };
      return finding.effects.length ? [finding] : [];
    },
  };
}

export const renderBlockingJs = renderBlockingAnalyzer('script');
export const renderBlockingCss = renderBlockingAnalyzer('stylesheet');

export const webFonts: Analyzer = {
  id: 'web-fonts',
  analyze(ctx) {
    const { lang } = ctx;
    const el = ctx.snapshot.lcpElement;
    const lcp = ctx.derived.lcp;
    const render = phase(ctx, 'lcp.renderDelay');
    if (!el || el.kind !== 'text' || lcp === undefined || !render) return [];
    const fonts = ctx.snapshot.resources.filter(
      (r) => r.type === 'font' && r.endTime <= lcp + 1 && lcp - r.endTime < 200 && r.endTime > render.start,
    );
    if (!fonts.length) return [];
    const latest = fonts.reduce((a, b) => (b.endTime > a.endTime ? b : a));
    const saving = Math.min(latest.endTime - Math.max(latest.startTime, render.start), render.end - render.start) * 0.7;
    const mechanism = tr(lang, 'The main text is drawn only when its web font arrives (invisible text while loading).', 'El texto principal se dibuja recién cuando llega su fuente web (texto invisible mientras carga).');
    const finding: Finding = {
      id: 'web-fonts',
      ruleId: 'web-fonts',
      category: 'fonts',
      title: tr(lang, `Web font holds the main text: ${name(ctx, latest, 40)}`, `Una fuente web retiene el texto principal: ${name(ctx, latest, 40)}`),
      explanation: tr(
        lang,
        `The main content is text and it was painted ${ms(ctx, lcp - latest.endTime)} after the font ${name(ctx, latest)} finished downloading. The text waited for the font.`,
        `El contenido principal es texto y se pintó ${ms(ctx, lcp - latest.endTime)} después de que terminó de descargarse la fuente ${name(ctx, latest)}. El texto esperó a la fuente.`,
      ),
      evidence: fonts.map((r) => ({ label: name(ctx, r, 50), value: `${bytes(ctx, bytesOf(r))}, ${ms(ctx, r.startTime)} → ${ms(ctx, r.endTime)}`, resourceId: r.id })),
      effects: effects(effect(ctx, 'lcp.renderDelay', saving, mechanism)),
      confidence: 0.45,
      investigation: [
        tr(lang, 'Use `font-display: swap` (or `optional`) so text appears with a fallback font.', 'Usa `font-display: swap` (u `optional`) para que el texto aparezca con una fuente de respaldo.'),
        tr(lang, 'Preload the font used above the fold and subset it to the characters you need.', 'Precarga la fuente usada en la primera pantalla y recórtala a los caracteres que necesitas.'),
      ],
      resources: fonts.map((r) => r.id),
    };
    return finding.effects.length ? [finding] : [];
  },
};

export const domSize: Analyzer = {
  id: 'dom-size',
  analyze(ctx) {
    const { lang } = ctx;
    const nodes = ctx.snapshot.dom?.nodes;
    if (nodes === undefined || nodes <= 1500) return [];
    const saving = nodes > 3000 ? Math.min(ctx.derived.tbt ?? 0, ((nodes - 1500) / 1000) * 15) : 0;
    const mechanism = tr(lang, 'Every style and layout pass touches all nodes; a large DOM makes each one slower.', 'Cada cálculo de estilos y de diseño recorre todos los nodos; un DOM grande vuelve cada uno más lento.');
    return [
      {
        id: 'dom-size',
        ruleId: 'dom-size',
        category: 'rendering',
        title: tr(lang, `Large DOM: ${nodes.toLocaleString('en')} elements`, `DOM grande: ${nodes.toLocaleString('es')} elementos`),
        explanation: tr(
          lang,
          `The page has ${nodes} elements${ctx.snapshot.dom?.depth ? ` and a depth of ${ctx.snapshot.dom.depth}` : ''}. Style recalculation and layout cost grow with it.`,
          `La página tiene ${nodes} elementos${ctx.snapshot.dom?.depth ? ` y una profundidad de ${ctx.snapshot.dom.depth}` : ''}. El costo de recalcular estilos y el diseño crece con ese número.`,
        ),
        evidence: [{ label: tr(lang, 'Elements', 'Elementos'), value: String(nodes) }],
        effects: effects(effect(ctx, 'tbt.mainThread', saving, mechanism)),
        confidence: 0.3,
        investigation: [
          tr(lang, 'Render long lists lazily (virtualization) and remove hidden markup.', 'Renderiza listas largas de forma diferida (virtualización) y elimina marcado oculto.'),
          tr(lang, 'Use `content-visibility: auto` on sections below the fold.', 'Usa `content-visibility: auto` en las secciones fuera de la primera pantalla.'),
        ],
      },
    ];
  },
};
