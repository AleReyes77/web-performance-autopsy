// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * Self-contained HTML report: one file, no JavaScript, no external requests. Every string that comes
 * from the analyzed page is escaped, and a strict Content-Security-Policy forbids scripts entirely.
 */
import { categoryLabel, labels, metricName, metricShort, ratingLabel, tr, typeLabel } from '../i18n.js';
import type { AutopsyReport, Lang, MetricBreakdown, RankedFinding, ResourceType } from '../types.js';
import { formatBytes, formatMetric, formatMs, formatPercent, THRESHOLDS } from '../util.js';
import { conditionsText, confidenceText, savingsText, sourceText } from './common.js';
import { pickRows } from './text.js';

export function esc(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const TYPE_COLOR: Record<ResourceType, string> = {
  document: '#64748b',
  script: '#d97706',
  stylesheet: '#7c3aed',
  image: '#059669',
  font: '#db2777',
  fetch: '#2563eb',
  xhr: '#2563eb',
  media: '#0891b2',
  other: '#94a3b8',
};

const PHASE_COLOR = ['#475569', '#f59e0b', '#ef4444', '#8b5cf6', '#0ea5e9'];

export function toHtml(report: AutopsyReport): string {
  const lang = report.lang;
  const l = labels(lang);
  const url = report.page.finalUrl ?? report.page.url;
  const cond = conditionsText(report, lang);
  const primary = report.breakdowns.find((b) => b.metric === report.primaryMetric) ?? report.breakdowns[0];

  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${esc(l.title)} — ${esc(url)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header class="head">
  <p class="kicker">${esc(l.title)} · ${esc(report.generatedAt.slice(0, 10))}</p>
  <h1 class="url">${esc(url)}</h1>
  <p class="meta">${esc(l.source)}: ${esc(sourceText(report, lang))}${cond ? ` · ${esc(cond)}` : ''}</p>
</header>

<section class="verdict">
  <p class="headline">${esc(report.headline)}</p>
  <div class="tiles">${report.metrics.map((m) => tile(m.id, m.value, m.rating, lang, m.spread)).join('')}</div>
  ${report.fieldMetrics?.length ? `<p class="field">${esc(l.fieldData)}: ${report.fieldMetrics.map((f) => `<b>${esc(metricShort(f.id))}</b> ${esc(formatMetric(f.id, f.p75, lang))}`).join(' · ')}</p>` : ''}
</section>

${primary ? breakdownHtml(primary, lang) : ''}

<section>
  <h2>${esc(l.investigation)}</h2>
  ${report.bottleneck ? `<p class="label">${esc(l.probableBottleneck)}</p>${findingCard(report.bottleneck, lang, true)}` : `<p>${esc(l.noFindings)}</p>`}
  ${report.secondary.length ? `<p class="label">${esc(l.secondaryBottlenecks)}</p><div class="grid">${report.secondary.map((f) => findingCard(f, lang, false)).join('')}</div>` : ''}
  ${report.others.length ? `<p class="label">${esc(l.otherFindings)}</p><div class="grid">${report.others.map((f) => findingCard(f, lang, false)).join('')}</div>` : ''}
  ${report.observations.length ? `<p class="label">${esc(l.observations)}</p><ul class="plain">${report.observations.map((f) => `<li><details><summary>${esc(f.title)}</summary><p>${esc(f.explanation)}</p><ul>${f.investigation.map((s) => `<li>${esc(s)}</li>`).join('')}</ul></details></li>`).join('')}</ul>` : ''}
</section>

${causalHtml(report, lang)}

${waterfallHtml(report, lang)}

${contextHtml(report, lang)}

${report.warnings.length ? `<section><h2>${esc(l.warnings)}</h2><ul class="warn">${report.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>` : ''}

<footer>${esc(l.generatedBy)} ${esc(report.tool.version)} · AGPL-3.0-or-later</footer>
</main>
</body>
</html>
`;
}

function tile(id: AutopsyReport['metrics'][number]['id'], value: number, rating: string | undefined, lang: Lang, spread?: number): string {
  const target = formatMetric(id, THRESHOLDS[id][0], lang);
  return `<div class="tile ${esc(rating ?? '')}" title="${esc(metricName(id, lang))}">
  <span class="tname">${esc(metricShort(id))}</span>
  <span class="tval">${esc(formatMetric(id, value, lang))}${spread ? `<small> ±${esc(formatMetric(id, spread / 2, lang))}</small>` : ''}</span>
  <span class="trate">${esc(ratingLabel(rating as never, lang))} · ≤ ${esc(target)}</span>
</div>`;
}

function breakdownHtml(b: MetricBreakdown, lang: Lang): string {
  const l = labels(lang);
  const total = b.metric === 'cls' ? b.value : b.phases.reduce((s, p) => s + p.duration, 0) || 1;
  const bar = b.phases
    .map((p, i) => {
      const pct = Math.max(0, (p.duration / total) * 100);
      return `<span class="seg" style="width:${pct.toFixed(2)}%;background:${PHASE_COLOR[i % PHASE_COLOR.length]}" title="${esc(p.label)}: ${esc(formatMetric(b.metric, p.duration, lang))}"></span>`;
    })
    .join('');
  const rows = b.phases
    .map((p, i) => {
      const causes = p.attributions
        .filter((a) => a.ms > 0)
        .map((a) => `<li><a href="#${esc(anchor(a.findingId))}">${esc(a.title)}</a> <span class="num">${esc(formatMetric(b.metric, a.ms, lang))}</span></li>`)
        .join('');
      const unexplained = p.unexplained > 0 && p.attributions.length ? `<li class="muted">${esc(l.unexplained)} <span class="num">${esc(formatMetric(b.metric, p.unexplained, lang))}</span></li>` : '';
      return `<div class="phase"><div class="pname"><i style="background:${PHASE_COLOR[i % PHASE_COLOR.length]}"></i>${esc(p.label)}<span class="num">${esc(formatMetric(b.metric, p.duration, lang))}</span></div>${causes || unexplained ? `<ul class="causes">${causes}${unexplained}</ul>` : ''}</div>`;
    })
    .join('');
  return `<section>
  <h2>${esc(l.whereTimeGoes)} — ${esc(metricShort(b.metric))} ${esc(formatMetric(b.metric, b.value, lang))}</h2>
  ${b.explainedFraction < 1 ? `<p class="muted">${esc(formatPercent(b.explainedFraction))} ${esc(l.explained)}</p>` : ''}
  <div class="bar">${bar}</div>
  <div class="phases">${rows}</div>
</section>`;
}

function anchor(id: string): string {
  return `f-${id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
}

function findingCard(f: RankedFinding, lang: Lang, full: boolean): string {
  const l = labels(lang);
  const savings = savingsText(f, lang);
  const evidence = f.evidence.length
    ? `<table class="ev">${f.evidence.map((e) => `<tr><th>${esc(e.label)}</th><td>${esc(e.value)}</td></tr>`).join('')}</table>`
    : '';
  const steps = `<ol class="steps">${f.investigation.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
  const body = `<p>${esc(f.explanation)}</p>`;
  return `<article class="card ${full ? 'main' : ''}" id="${esc(anchor(f.id))}">
  <div class="ctop"><span class="cat">${esc(categoryLabel(f.category, lang))}</span>${savings ? `<span class="save">${esc(savings)}</span>` : ''}</div>
  <h3>${esc(f.title)}</h3>
  <p class="muted small">${esc(confidenceText(f.confidence, lang))} · ${esc(l.score)} ${esc(f.score)}${f.plugin ? ` · plugin ${esc(f.plugin)}` : ''}</p>
  ${full ? `${body}<h4>${esc(l.evidence)}</h4>${evidence}<h4>${esc(l.suggestedInvestigation)}</h4>${steps}` : `${body}<details><summary>${esc(l.evidence)} · ${esc(l.suggestedInvestigation)}</summary>${evidence}${steps}</details>`}
</article>`;
}

function causalHtml(report: AutopsyReport, lang: Lang): string {
  const l = labels(lang);
  const { nodes, edges } = report.causalGraph;
  const metrics = nodes.filter((n) => n.kind === 'metric');
  if (!metrics.length) return '';
  const label = (id: string) => nodes.find((n) => n.id === id)?.label ?? id;
  const items = metrics
    .map((m) => {
      const phases = edges.filter((e) => e.to === m.id);
      const phaseItems = phases
        .map((pe) => {
          const causes = edges.filter((e) => e.to === pe.from && e.weight > 0).sort((a, b) => b.weight - a.weight);
          if (!causes.length) return '';
          const causeItems = causes
            .map((ce) => {
              const feeders = edges.filter((e) => e.to === ce.from && e.weight === 0);
              return `<li><a href="#${esc(anchor(ce.from))}">${esc(label(ce.from))}</a> <span class="num">${esc(formatMetric(m.id as never, ce.weight, lang))}</span><br><span class="muted small">${esc(ce.mechanism)}</span>${feeders.length ? `<ul>${feeders.map((fe) => `<li class="small">↳ ${esc(label(fe.from))}</li>`).join('')}</ul>` : ''}</li>`;
            })
            .join('');
          return `<li><b>${esc(label(pe.from))}</b> <span class="num">${esc(formatMetric(m.id as never, pe.weight, lang))}</span><ul>${causeItems}</ul></li>`;
        })
        .filter(Boolean)
        .join('');
      if (!phaseItems) return '';
      return `<li><b>${esc(m.label)} ${esc(formatMetric(m.id as never, m.value ?? 0, lang))}</b> <span class="pill ${esc(m.rating ?? '')}">${esc(ratingLabel(m.rating, lang))}</span><ul>${phaseItems}</ul></li>`;
    })
    .filter(Boolean)
    .join('');
  if (!items) return '';
  return `<section><h2>${esc(l.causalChain)}</h2><p class="muted small">${esc(tr(lang, 'Metric ← phase ← cause. Numbers are the estimated saving if the cause is removed, de-duplicated inside each phase.', 'Métrica ← fase ← causa. Los números son el ahorro estimado si se elimina la causa, sin contar dos veces dentro de cada fase.'))}</p><ul class="tree">${items}</ul></section>`;
}

function waterfallHtml(report: AutopsyReport, lang: Lang): string {
  const l = labels(lang);
  const all = report.context.waterfall;
  if (!all.length) return '';
  const rows = pickRows(all, 60);
  const markers = report.metrics.filter((m) => ['fcp', 'lcp', 'load'].includes(m.id));
  const end = Math.max(...all.map((r) => r.end), ...markers.map((m) => m.value), 1);
  const W = 1100;
  const labelW = 330;
  const sizeW = 70;
  const chartW = W - labelW - sizeW;
  const rowH = 18;
  const top = 44;
  const H = top + rows.length * rowH + 10;
  const x = (t: number) => labelW + (t / end) * chartW;
  const ticks = Array.from({ length: 6 }, (_, i) => (end * i) / 5);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(l.waterfall)}" class="wf">`;
  for (const t of ticks) {
    svg += `<line x1="${x(t).toFixed(1)}" y1="${top - 6}" x2="${x(t).toFixed(1)}" y2="${H}" class="grid"/><text x="${x(t).toFixed(1)}" y="12" class="tick">${esc(formatMs(t, lang))}</text>`;
  }
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    const rs = r.responseStart ?? r.start;
    const color = TYPE_COLOR[r.type];
    if (r.isLcp) svg += `<rect x="0" y="${y}" width="${W}" height="${rowH}" class="lcprow"/>`;
    const name = `${r.isLcp ? '★ ' : r.renderBlocking ? '⛔ ' : ''}${r.label}`;
    svg += `<text x="4" y="${y + 13}" class="lbl${r.thirdParty ? ' tp' : ''}">${esc(name.length > 46 ? `${name.slice(0, 45)}…` : name)}</text>`;
    svg += `<rect x="${x(r.start).toFixed(1)}" y="${y + 4}" width="${Math.max(1, x(rs) - x(r.start)).toFixed(1)}" height="${rowH - 8}" fill="${color}" opacity="0.35"/>`;
    svg += `<rect x="${x(rs).toFixed(1)}" y="${y + 4}" width="${Math.max(1.5, x(r.end) - x(rs)).toFixed(1)}" height="${rowH - 8}" fill="${color}"${r.renderBlocking ? ' class="blk"' : ''}><title>${esc(`${r.url}\n${formatMs(r.start, lang)} → ${formatMs(r.end, lang)} · ${formatBytes(r.transferSize ?? 0, lang)}`)}</title></rect>`;
    svg += `<text x="${W - 4}" y="${y + 13}" class="size">${esc(formatBytes(r.transferSize ?? 0, lang))}</text>`;
  });
  // Marker labels on staggered lines so close metrics (load and FCP at ~3 s) do not overlap.
  markers.forEach((m, i) => {
    const labelY = 24 + (i % 2) * 11;
    svg += `<line x1="${x(m.value).toFixed(1)}" y1="${labelY + 2}" x2="${x(m.value).toFixed(1)}" y2="${H}" class="mark ${m.id}"/><text x="${(x(m.value) + 3).toFixed(1)}" y="${labelY}" class="mtxt">${esc(metricShort(m.id))}</text>`;
  });
  svg += '</svg>';
  const legend = (Object.keys(TYPE_COLOR) as ResourceType[])
    .filter((t) => t !== 'xhr' && all.some((r) => r.type === t))
    .map((t) => `<span><i style="background:${TYPE_COLOR[t]}"></i>${esc(typeLabel(t, lang))}</span>`)
    .join('');
  return `<section><h2>${esc(l.waterfall)} <span class="muted small">(${rows.length}/${all.length} ${esc(l.requests)})</span></h2><div class="legend">${legend}<span>★ LCP</span><span>⛔ ${esc(l.blocking)}</span></div><div class="wfwrap">${svg}</div></section>`;
}

function contextHtml(report: AutopsyReport, lang: Lang): string {
  const l = labels(lang);
  const ctx = report.context;
  const types = Object.entries(ctx.byType)
    .sort((a, b) => b[1].transferSize - a[1].transferSize)
    .map(([t, v]) => `<tr><td>${esc(typeLabel(t as ResourceType, lang))}</td><td class="num">${v.requests}</td><td class="num">${esc(formatBytes(v.transferSize, lang))}</td></tr>`)
    .join('');
  const third = ctx.thirdParty.length
    ? `<div><h3>${esc(l.thirdParties)}</h3><table class="tbl"><tr><th>${esc(l.site)}</th><th>${esc(l.requests)}</th><th>${esc(l.bytes)}</th><th>${esc(l.mainThread)}</th></tr>${ctx.thirdParty
        .slice(0, 12)
        .map((t) => `<tr><td>${esc(t.entity ? `${t.entity} (${t.site})` : t.site)}</td><td class="num">${t.requests}</td><td class="num">${esc(formatBytes(t.transferSize, lang))}</td><td class="num">${esc(formatMs(t.mainThreadMs, lang))}</td></tr>`)
        .join('')}</table></div>`
    : '';
  const js = ctx.javascript;
  const shifts = ctx.layoutShifts.length
    ? `<div><h3>${esc(l.layoutShifts)}</h3><table class="tbl">${ctx.layoutShifts
        .map((s) => `<tr><td class="num">${s.time !== undefined ? esc(formatMs(s.time, lang)) : '—'}</td><td class="num">+${esc(s.value.toFixed(3))}</td><td>${esc(s.selectors.slice(0, 3).join(', '))}</td></tr>`)
        .join('')}</table></div>`
    : '';
  return `<section><h2>${esc(tr(lang, 'Page composition', 'Composición de la página'))}</h2>
<div class="cols">
<div><h3>${ctx.requests} ${esc(l.requests)} · ${esc(formatBytes(ctx.transferSize, lang))}</h3><table class="tbl">${types}</table>
<p class="small">${esc(l.javascript)}: ${js.scripts} · ${esc(formatBytes(js.transferSize, lang))}${js.unusedBytes ? ` · ${esc(formatBytes(js.unusedBytes, lang))} ${esc(l.unused)}` : ''}${js.mainThreadMs ? ` · ${esc(formatMs(js.mainThreadMs, lang))} ${esc(l.mainThread)}` : ''}</p></div>
${third}${shifts}
</div></section>`;
}

const CSS = `
:root{--bg:#f7f6f2;--paper:#fff;--ink:#17181c;--muted:#6b6e76;--line:#e3e1da;--accent:#b42318;--good:#12805c;--ni:#b25e09;--poor:#c4320a;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#121316;--paper:#1b1d22;--ink:#ecebe7;--muted:#9a9ca3;--line:#2c2f36;--accent:#ff6b5b;--good:#3ccf91;--ni:#f0a53a;--poor:#ff7a59}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1160px;margin:0 auto;padding:32px 20px 60px}
a{color:inherit;text-decoration-color:var(--line);text-underline-offset:3px}a:hover{text-decoration-color:var(--accent)}
.kicker{font:600 12px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--accent);margin:0 0 10px}
.url{font-size:26px;line-height:1.2;margin:0;word-break:break-all}.meta{color:var(--muted);margin:8px 0 0;font-size:13px}
section{margin-top:36px}h2{font-size:13px;font-family:var(--mono);text-transform:uppercase;letter-spacing:.1em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:8px;margin:0 0 16px}
h3{font-size:18px;margin:6px 0 4px;line-height:1.3}h4{font:600 12px var(--mono);text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:18px 0 6px}
.verdict{background:var(--paper);border:1px solid var(--line);border-left:4px solid var(--accent);padding:22px 24px;border-radius:6px}
.headline{font-size:22px;font-weight:650;margin:0 0 18px;line-height:1.35}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
.tile{border:1px solid var(--line);border-radius:6px;padding:10px 12px;display:flex;flex-direction:column;gap:2px;border-top:3px solid var(--muted)}
.tile.good{border-top-color:var(--good)}.tile.needs-improvement{border-top-color:var(--ni)}.tile.poor{border-top-color:var(--poor)}
.tname{font:600 12px var(--mono);color:var(--muted)}.tval{font-size:24px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}.tval small{font-size:12px;color:var(--muted);font-weight:400}.trate{font-size:12px;color:var(--muted)}
.field{margin:14px 0 0;font-size:13px;color:var(--muted)}
.bar{display:flex;height:22px;border-radius:4px;overflow:hidden;border:1px solid var(--line);margin:6px 0 14px}.seg{display:block;height:100%}
.phases{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}
.phase{background:var(--paper);border:1px solid var(--line);border-radius:6px;padding:10px 12px}
.pname{display:flex;align-items:center;gap:8px;font-weight:600}.pname i{width:10px;height:10px;border-radius:2px;display:inline-block}.pname .num{margin-left:auto}
.causes{margin:8px 0 0;padding-left:18px;font-size:13px}.causes li{margin:3px 0}
.num{font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:.92em;white-space:nowrap}
.muted{color:var(--muted)}.small{font-size:12.5px}.label{font:600 12px var(--mono);text-transform:uppercase;letter-spacing:.1em;color:var(--accent);margin:22px 0 8px}
.card{background:var(--paper);border:1px solid var(--line);border-radius:6px;padding:14px 16px}.card.main{border:1px solid var(--accent);box-shadow:0 1px 0 var(--line)}
.card.main h3{font-size:24px}.card p{margin:6px 0}
.ctop{display:flex;justify-content:space-between;gap:10px;font:600 11px var(--mono);text-transform:uppercase;letter-spacing:.08em;color:var(--muted)}.save{color:var(--accent)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}
.ev{border-collapse:collapse;width:100%;font-size:13.5px}.ev th{text-align:left;font-weight:500;color:var(--muted);padding:4px 12px 4px 0;width:36%;vertical-align:top}.ev td{padding:4px 0;word-break:break-word}.ev tr{border-bottom:1px dashed var(--line)}
.steps{padding-left:20px;margin:6px 0}.steps li{margin:4px 0}
details summary{cursor:pointer;color:var(--muted);font-size:13px;margin-top:6px}
.plain{padding-left:18px}
.tree,.tree ul{list-style:none;padding-left:18px;margin:4px 0}.tree{padding-left:0}.tree li{margin:6px 0;position:relative}.tree ul{border-left:1px solid var(--line)}
.pill{font:600 11px var(--mono);padding:1px 6px;border-radius:10px;border:1px solid var(--line)}.pill.good{color:var(--good)}.pill.needs-improvement{color:var(--ni)}.pill.poor{color:var(--poor)}
.legend{display:flex;flex-wrap:wrap;gap:14px;font-size:12.5px;color:var(--muted);margin-bottom:8px}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
.wfwrap{overflow-x:auto;background:var(--paper);border:1px solid var(--line);border-radius:6px;padding:8px}
.wf{width:100%;min-width:760px;height:auto;font-family:var(--mono)}.wf .lbl{font-size:11px;fill:var(--ink)}.wf .lbl.tp{fill:var(--muted)}.wf .size{font-size:10.5px;fill:var(--muted);text-anchor:end}
.wf .tick{font-size:10px;fill:var(--muted);text-anchor:middle}.wf .grid{stroke:var(--line);stroke-width:1}.wf .lcprow{fill:var(--accent);opacity:.08}
.wf .mark{stroke-width:1.5;stroke-dasharray:4 3}.wf .mark.fcp{stroke:#0ea5e9}.wf .mark.lcp{stroke:var(--accent)}.wf .mark.load{stroke:var(--muted)}.wf .mtxt{font-size:10px;fill:var(--ink);font-weight:700}
.wf .blk{stroke:var(--poor);stroke-width:1.2}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:20px}
.tbl{border-collapse:collapse;width:100%;font-size:13px}.tbl th,.tbl td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--line)}.tbl th{color:var(--muted);font-weight:500}
.warn{font-size:13px;color:var(--muted)}
footer{margin-top:48px;font:12px var(--mono);color:var(--muted)}
@media print{body{background:#fff}.card,.phase,.verdict,.wfwrap{break-inside:avoid}}
`;
