// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** Third-party cost: main-thread time, bytes and render-blocking requests per external site. */
import { tr } from '../i18n.js';
import type { Analyzer, AnalyzerContext, Finding, Resource, ThirdPartySummary } from '../types.js';
import { bytesOf, siteOf, sum } from '../util.js';
import { bytes, effect, effects, ms, name, phase } from './helpers.js';
import { taskTimeIn } from './javascript.js';

const ENTITIES: Record<string, string> = {
  'googletagmanager.com': 'Google Tag Manager',
  'google-analytics.com': 'Google Analytics',
  'doubleclick.net': 'Google Ads',
  'googlesyndication.com': 'Google AdSense',
  'googleadservices.com': 'Google Ads',
  'googleapis.com': 'Google APIs / Fonts',
  'gstatic.com': 'Google Static',
  'youtube.com': 'YouTube',
  'ytimg.com': 'YouTube',
  'facebook.net': 'Meta Pixel',
  'facebook.com': 'Facebook',
  'instagram.com': 'Instagram',
  'hotjar.com': 'Hotjar',
  'clarity.ms': 'Microsoft Clarity',
  'intercom.io': 'Intercom',
  'intercomcdn.com': 'Intercom',
  'hs-scripts.com': 'HubSpot',
  'hubspot.com': 'HubSpot',
  'tiktok.com': 'TikTok',
  'twitter.com': 'X (Twitter)',
  'twimg.com': 'X (Twitter)',
  'licdn.com': 'LinkedIn',
  'linkedin.com': 'LinkedIn',
  'jsdelivr.net': 'jsDelivr CDN',
  'unpkg.com': 'unpkg CDN',
  'cloudflare.com': 'Cloudflare CDN',
  'segment.com': 'Segment',
  'segment.io': 'Segment',
  'sentry-cdn.com': 'Sentry',
  'sentry.io': 'Sentry',
  'nr-data.net': 'New Relic',
  'newrelic.com': 'New Relic',
  'tawk.to': 'Tawk.to',
  'zdassets.com': 'Zendesk',
  'cookiebot.com': 'Cookiebot',
  'cookielaw.org': 'OneTrust',
  'onetrust.com': 'OneTrust',
  'stripe.com': 'Stripe',
  'paypal.com': 'PayPal',
  'shopify.com': 'Shopify',
  'vimeo.com': 'Vimeo',
  'vimeocdn.com': 'Vimeo',
};

export function entityOf(site: string): string | undefined {
  return ENTITIES[site];
}

export function thirdPartyGroups(ctx: Pick<AnalyzerContext, 'snapshot' | 'derived'>): Map<string, Resource[]> {
  const groups = new Map<string, Resource[]>();
  for (const r of ctx.snapshot.resources) {
    if (!r.thirdParty) continue;
    const site = siteOf(r.url);
    groups.set(site, [...(groups.get(site) ?? []), r]);
  }
  return groups;
}

export function summarizeThirdParties(ctx: Pick<AnalyzerContext, 'snapshot' | 'derived'>): ThirdPartySummary[] {
  const out: ThirdPartySummary[] = [];
  for (const [site, list] of thirdPartyGroups(ctx)) {
    const urls = new Set(list.map((r) => r.url));
    let mainThreadMs = 0;
    for (const [url, time] of ctx.derived.scriptTime) if (urls.has(url) || siteOf(url) === site) mainThreadMs += time.total;
    out.push({
      site,
      entity: entityOf(site),
      requests: list.length,
      transferSize: sum(list.map(bytesOf)),
      mainThreadMs: Math.round(mainThreadMs),
      renderBlocking: list.filter((r) => r.renderBlocking === 'yes' || r.renderBlocking === 'probable').length,
    });
  }
  return out.sort((a, b) => b.mainThreadMs - a.mainThreadMs || b.transferSize - a.transferSize);
}

export const thirdParties: Analyzer = {
  id: 'third-party',
  analyze(ctx) {
    const { lang } = ctx;
    const groups = thirdPartyGroups(ctx);
    const inRender = taskTimeIn(ctx.derived.blockingTasks, phase(ctx, 'lcp.renderDelay'));
    const inFcp = taskTimeIn(ctx.snapshot.longTasks ?? [], phase(ctx, 'fcp.renderBlocking'));
    const findings: Finding[] = [];
    for (const summary of summarizeThirdParties(ctx)) {
      const list = groups.get(summary.site) ?? [];
      let blocking = 0;
      let renderMs = 0;
      let fcpMs = 0;
      for (const [url, time] of ctx.derived.scriptTime) {
        if (siteOf(url) !== summary.site) continue;
        blocking += time.blocking;
        renderMs += inRender.get(url) ?? 0;
        fcpMs += inFcp.get(url) ?? 0;
      }
      if (!(blocking >= 50 || summary.transferSize >= 150_000 || summary.renderBlocking > 0)) continue;
      const label = summary.entity ? `${summary.entity} (${summary.site})` : summary.site;
      const mechanism = tr(
        lang,
        'Code from another company runs on your main thread and downloads over your users’ connection.',
        'Código de otra empresa corre en tu hilo principal y se descarga por la conexión de tus usuarios.',
      );
      const parts = [
        summary.mainThreadMs ? tr(lang, `${ms(ctx, summary.mainThreadMs)} main thread`, `${ms(ctx, summary.mainThreadMs)} de hilo principal`) : '',
        bytes(ctx, summary.transferSize),
      ].filter(Boolean);
      findings.push({
        id: `third-party:${summary.site}`,
        ruleId: 'third-party',
        category: 'third-party',
        title: tr(lang, `Third party: ${label} (${parts.join(', ')})`, `Tercero: ${label} (${parts.join(', ')})`),
        explanation: tr(
          lang,
          `${label} made ${summary.requests} request(s), transferred ${bytes(ctx, summary.transferSize)}${summary.mainThreadMs ? ` and ran ${ms(ctx, summary.mainThreadMs)} of JavaScript (${ms(ctx, blocking)} blocking)` : ''}${summary.renderBlocking ? `; ${summary.renderBlocking} of its requests block rendering` : ''}.`,
          `${label} hizo ${summary.requests} petición(es), transfirió ${bytes(ctx, summary.transferSize)}${summary.mainThreadMs ? ` y ejecutó ${ms(ctx, summary.mainThreadMs)} de JavaScript (${ms(ctx, blocking)} bloqueantes)` : ''}${summary.renderBlocking ? `; ${summary.renderBlocking} de sus peticiones bloquean el render` : ''}.`,
        ),
        evidence: list
          .sort((a, b) => bytesOf(b) - bytesOf(a))
          .slice(0, 6)
          .map((r) => ({ label: name(ctx, r, 60), value: bytes(ctx, bytesOf(r)), resourceId: r.id })),
        effects: effects(
          effect(ctx, 'tbt.mainThread', blocking, mechanism),
          effect(ctx, 'lcp.renderDelay', renderMs, mechanism, 20),
          effect(ctx, 'fcp.renderBlocking', fcpMs, mechanism, 20),
        ),
        confidence: 0.65,
        investigation: [
          tr(lang, 'Ask whether this tool is still needed on this page; remove it if not.', 'Pregunta si esta herramienta sigue haciendo falta en esta página; quítala si no.'),
          tr(lang, 'Load it after the page is interactive (or on user interaction) instead of in the <head>.', 'Cárgala cuando la página ya sea interactiva (o al interactuar) en lugar de en el <head>.'),
          tr(lang, 'Measure with and without it (block the domain in DevTools → Network request blocking).', 'Mide con y sin ella (bloquea el dominio en DevTools → Network request blocking).'),
        ],
        resources: list.map((r) => r.id),
      });
    }
    return findings;
  },
};
