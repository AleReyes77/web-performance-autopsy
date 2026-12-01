import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  analyze,
  analyzeInput,
  AutopsyInputError,
  checkBudget,
  compareReports,
  comparisonToMarkdown,
  derive,
  detectFormat,
  diagnoseShift,
  formatMs,
  largestSessionWindow,
  libraryKey,
  normalizeSnapshot,
  parseBudget,
  rate,
  siteOf,
  toHtml,
  toMarkdown,
  toSnapshot,
  toText,
  type AutopsyPlugin,
  type PageSnapshot,
  type Resource,
} from '@web-performance-autopsy/core';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../../../examples/fixtures/${name}`, import.meta.url), 'utf8'));

const PAGE = 'https://shop.example.com/';

function res(partial: Partial<Resource> & Pick<Resource, 'id' | 'url' | 'type' | 'startTime' | 'endTime'>): Resource {
  return { responseStart: partial.startTime + (partial.endTime - partial.startTime) * 0.2, ...partial };
}

/** A page whose LCP is a 2.4 MB hero image, with a blocking script and a slow API. */
function scenario(overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    schemaVersion: 1,
    url: PAGE,
    source: 'browser',
    environment: { viewport: { width: 400, height: 800, deviceScaleFactor: 2 } },
    metrics: { ttfb: 300, fcp: 1200, lcp: 4200, load: 4300 },
    lcpElement: { kind: 'image', tag: 'IMG', url: `${PAGE}hero.jpg`, selector: 'img.hero' },
    resources: [
      res({ id: 'doc', url: PAGE, type: 'document', startTime: 0, responseStart: 300, endTime: 350, transferSize: 20_000, contentEncoding: 'br', priority: 'VeryHigh' }),
      res({ id: 'app', url: `${PAGE}app.js`, type: 'script', startTime: 360, responseStart: 450, endTime: 1100, transferSize: 300_000, resourceSize: 900_000, unusedBytes: 600_000, renderBlocking: 'yes', contentEncoding: 'gzip', initiator: { type: 'parser', url: PAGE } }),
      res({ id: 'hero', url: `${PAGE}hero.jpg`, type: 'image', mimeType: 'image/jpeg', startTime: 400, responseStart: 600, endTime: 3900, transferSize: 2_400_000, priority: 'Low', initiator: { type: 'parser', url: PAGE } }),
      res({ id: 'api', url: `${PAGE}api/products`, type: 'fetch', startTime: 1200, responseStart: 2600, endTime: 2650, transferSize: 3000, timing: { wait: 1350 }, initiator: { type: 'script', url: `${PAGE}app.js` } }),
    ],
    images: [{ url: `${PAGE}hero.jpg`, selector: 'img.hero', naturalWidth: 3000, naturalHeight: 2000, displayWidth: 400, displayHeight: 267, hasDimensions: true, inViewport: true }],
    longTasks: [{ start: 1300, duration: 300, attribution: [{ url: `${PAGE}app.js`, duration: 280 }] }],
    layoutShifts: [],
    hasMainThreadData: true,
    ...overrides,
  };
}

describe('utilities', () => {
  it('groups hosts into sites', () => {
    assert.equal(siteOf('https://cdn.shop.example.com/a.js'), 'example.com');
    assert.equal(siteOf('https://www.tienda.com.ni/x'), 'tienda.com.ni');
    assert.equal(siteOf('http://127.0.0.1:4800/'), '127.0.0.1');
  });
  it('rates metrics with the Core Web Vitals thresholds', () => {
    assert.equal(rate('lcp', 2500), 'good');
    assert.equal(rate('lcp', 3000), 'needs-improvement');
    assert.equal(rate('lcp', 4001), 'poor');
    assert.equal(rate('cls', 0.3), 'poor');
  });
  it('formats in English and Spanish', () => {
    assert.equal(formatMs(4200), '4.2 s');
    assert.equal(formatMs(4200, 'es'), '4,2 s');
    assert.equal(formatMs(650), '650 ms');
  });
  it('recognizes library names but not hashed bundles', () => {
    assert.equal(libraryKey('https://x.com/js/jquery-3.6.0.min.js'), 'jquery');
    assert.equal(libraryKey('https://x.com/app.3f9a1c.js'), undefined);
  });
});

describe('input validation', () => {
  it('detects every supported format', () => {
    assert.equal(detectFormat(fixture('slow-site.snapshot.json')), 'snapshot');
    assert.equal(detectFormat(fixture('slow-site.har')), 'har');
    assert.equal(detectFormat(fixture('slow-site.lighthouse.json')), 'lighthouse');
    assert.equal(detectFormat({ hello: 1 }), undefined);
  });
  it('rejects unknown input with a clear error', () => {
    assert.throws(() => toSnapshot({ hello: 'world' }), AutopsyInputError);
    assert.throws(() => normalizeSnapshot({ schemaVersion: 1, resources: [] }), /url/);
  });
  it('strips control characters and drops invalid numbers', () => {
    const s = normalizeSnapshot({
      schemaVersion: 1,
      url: 'https://a.com/\u001b[31mred',
      metrics: { lcp: 'slow', fcp: 900, cls: Number.NaN },
      resources: [{ url: 'https://a.com/x.js\u0007', startTime: 1, endTime: 'x', type: 'script' }, { nope: true }],
    });
    assert.equal(s.url, 'https://a.com/[31mred');
    assert.deepEqual(s.metrics, { fcp: 900 });
    assert.equal(s.resources.length, 1);
    assert.equal(s.resources[0]!.url, 'https://a.com/x.js');
    assert.equal(s.resources[0]!.endTime, 1);
  });
  it('marks third-party resources by site', () => {
    const s = normalizeSnapshot({ schemaVersion: 1, url: PAGE, metrics: {}, resources: [
      { url: 'https://static.example.com/a.js', startTime: 0, endTime: 1 },
      { url: 'https://www.googletagmanager.com/gtm.js', startTime: 0, endTime: 1 },
    ] });
    assert.deepEqual(s.resources.map((r) => r.thirdParty), [false, true]);
  });
});

describe('derived phases', () => {
  it('splits LCP into first byte, load delay, load duration and render delay', () => {
    const d = derive(normalizeSnapshot(scenario()));
    const phases = d.phases.lcp!;
    assert.deepEqual(phases.map((p) => p.id), ['lcp.ttfb', 'lcp.loadDelay', 'lcp.loadDuration', 'lcp.renderDelay']);
    assert.deepEqual(phases.map((p) => Math.round(p.end - p.start)), [300, 100, 3500, 300]);
    assert.equal(phases.reduce((s, p) => s + (p.end - p.start), 0), 4200);
  });
  it('computes CLS from the largest session window', () => {
    const shifts = [
      { time: 100, value: 0.05, sources: [] },
      { time: 600, value: 0.05, sources: [] },
      { time: 3000, value: 0.2, sources: [] },
    ];
    assert.deepEqual(largestSessionWindow(shifts).map((s) => s.time), [3000]);
    assert.equal(derive(normalizeSnapshot(scenario({ layoutShifts: shifts }))).cls, 0.2);
    assert.equal(derive(normalizeSnapshot(scenario({ layoutShifts: [] }))).cls, 0);
  });
  it('links a script-created request to the API response that revealed it', () => {
    const s = normalizeSnapshot(fixture('slow-site.snapshot.json'));
    const d = derive(s);
    const chain = d.chainOf(d.lcpResource!).map((r) => new URL(r.url).pathname);
    assert.deepEqual(chain.slice(-2), ['/api/hero', '/img/hero.png']);
  });
});

describe('causal engine', () => {
  it('names the heavy LCP image as the probable bottleneck', () => {
    const report = analyze(scenario());
    assert.equal(report.primaryMetric, 'lcp');
    assert.equal(report.bottleneck?.ruleId, 'heavy-image');
    assert.match(report.bottleneck!.title, /Hero image: 2\.4 MB/);
    assert.ok((report.bottleneck!.savings.lcp ?? 0) > 2000);
    assert.match(report.headline, /4\.2 s/);
  });
  it('never explains a phase more than once', () => {
    const report = analyze(scenario());
    for (const b of report.breakdowns) {
      for (const p of b.phases) {
        const explained = p.attributions.reduce((s, a) => s + a.ms, 0);
        assert.ok(explained <= p.duration + 1, `${p.id}: ${explained} > ${p.duration}`);
        assert.ok(p.unexplained >= 0);
      }
    }
  });
  it('puts findings without a measurable effect in observations', () => {
    const report = analyze(scenario());
    const slowApi = report.observations.find((f) => f.ruleId === 'slow-api');
    assert.ok(slowApi, 'the slow API did not delay the LCP image, so it is only an observation');
  });
  it('explains the recorded slow demo store end to end', () => {
    const report = analyzeInput(fixture('slow-site.snapshot.json'));
    assert.equal(report.bottleneck?.ruleId, 'heavy-image');
    const ids = [report.bottleneck!, ...report.secondary, ...report.others].map((f) => f.ruleId);
    for (const rule of ['lcp-late-discovery', 'slow-server-response', 'render-blocking-js', 'unused-javascript', 'layout-shift', 'slow-api']) {
      assert.ok(ids.includes(rule), `missing ${rule}`);
    }
    const lateDiscovery = [...report.secondary, ...report.others].find((f) => f.ruleId === 'lcp-late-discovery')!;
    const heroApi = [...report.secondary, ...report.others].find((f) => f.id.includes('/api/hero'))!;
    assert.ok(heroApi.leadsTo?.includes(lateDiscovery.id), 'the hero API feeds the late discovery');
    const lcp = report.breakdowns.find((b) => b.metric === 'lcp')!;
    assert.ok(lcp.explainedFraction > 0.8);
  });
  it('reports a fast page as good', () => {
    const report = analyzeInput(fixture('fixed-site.snapshot.json'));
    assert.equal(report.metrics.find((m) => m.id === 'lcp')?.rating, 'good');
    assert.match(report.headline, /loads well/);
  });
  it('writes the report in Spanish', () => {
    const report = analyze(scenario(), { lang: 'es' });
    assert.match(report.headline, /La página tarda 4,2 s en mostrar el contenido principal/);
    assert.match(report.bottleneck!.title, /Imagen principal/);
  });
});

describe('analyzers', () => {
  it('flags a lazy-loaded LCP image', () => {
    const s = scenario();
    s.images![0]!.loading = 'lazy';
    s.resources[2]!.startTime = 1500;
    s.resources[2]!.responseStart = 1600;
    const report = analyze(s);
    assert.ok([report.bottleneck, ...report.secondary, ...report.others].some((f) => f?.ruleId === 'lcp-lazy-loaded'));
  });
  it('diagnoses a shift right after an unsized image arrives', () => {
    const s = normalizeSnapshot(scenario({
      images: [{ url: `${PAGE}banner.png`, selector: 'img.banner', hasDimensions: false }],
      resources: [res({ id: 'b', url: `${PAGE}banner.png`, type: 'image', startTime: 100, responseStart: 900, endTime: 1500 })],
    }));
    const ctx = { snapshot: s, derived: derive(s), lang: 'en' as const, options: {} };
    assert.equal(diagnoseShift(ctx, { time: 1000, value: 0.1, sources: [{ tag: 'DIV', selector: 'main' }] }).kind, 'unsized-media');
    assert.equal(diagnoseShift(ctx, { time: 9000, value: 0.1, sources: [] }).kind, 'unknown');
  });
  it('detects API calls made one after another', () => {
    const s = scenario({ metrics: { ttfb: 100, fcp: 500, lcp: 3000 }, lcpElement: { kind: 'text' }, resources: [
      res({ id: 'doc', url: PAGE, type: 'document', startTime: 0, responseStart: 100, endTime: 120 }),
      res({ id: 'a', url: `${PAGE}api/user`, type: 'fetch', startTime: 400, endTime: 1200 }),
      res({ id: 'b', url: `${PAGE}api/orders`, type: 'fetch', startTime: 1210, endTime: 2100 }),
      res({ id: 'c', url: `${PAGE}api/stats`, type: 'fetch', startTime: 2110, endTime: 2900 }),
    ] });
    const report = analyze(s);
    const seq = [report.bottleneck, ...report.secondary, ...report.others].find((f) => f?.ruleId === 'sequential-api');
    assert.ok(seq, 'sequential API finding');
    assert.ok((seq!.savings.lcp ?? 0) > 500);
  });
  it('can disable rules', () => {
    const report = analyze(scenario(), { disabledRules: ['heavy-image'] });
    assert.notEqual(report.bottleneck?.ruleId, 'heavy-image');
  });
});

describe('importers', () => {
  it('imports a DevTools HAR as network-only evidence', () => {
    const s = toSnapshot(fixture('slow-site.har'));
    assert.equal(s.source, 'har');
    assert.equal(s.resources.length, 12);
    assert.equal(s.hasMainThreadData, false);
    assert.ok(s.resources.some((r) => r.type === 'stylesheet' && r.renderBlocking === 'probable'));
    assert.ok(s.warnings!.some((w) => /after the load event/.test(w)), 'warns about content loaded after onload');
    const report = analyze(s);
    assert.equal(report.primaryMetric, 'load');
  });
  it('imports a real Lighthouse 12 report', () => {
    const s = toSnapshot(fixture('slow-site.lighthouse.json'));
    assert.equal(s.source, 'lighthouse');
    assert.equal(s.lcpElement?.kind, 'image');
    assert.match(s.lcpElement!.url!, /\/img\/hero\.png$/);
    assert.ok(s.resources.find((r) => r.url.endsWith('/js/vendor.js'))!.unusedBytes! > 400_000);
    assert.ok(!s.images!.some((i) => i.loading === 'lazy'), 'a passing lcp-lazy-loaded audit is not a lazy image');
    const report = analyze(s);
    assert.equal(report.primaryMetric, 'cls');
    assert.equal(report.bottleneck?.ruleId, 'layout-shift');
    assert.ok(report.warnings.some((w) => /simulated throttling/.test(w)));
  });
});

describe('compare and budgets', () => {
  it('checks predicted savings against the measured change', () => {
    const before = analyzeInput(fixture('slow-site.snapshot.json'));
    const after = analyzeInput(fixture('fixed-site.snapshot.json'));
    const c = compareReports(before, after);
    const lcp = c.metrics.find((m) => m.id === 'lcp')!;
    assert.equal(lcp.verdict, 'improved');
    assert.ok(c.resolved.some((f) => f.id.startsWith('heavy-image:')));
    const p = c.predictions.find((x) => x.metric === 'lcp')!;
    assert.ok(p.ratio > 0.7 && p.ratio < 1.3, `prediction ratio ${p.ratio}`);
    assert.match(comparisonToMarkdown(c), /Before \/ after/);
  });
  it('treats small differences as noise', () => {
    const a = analyze(scenario());
    const b = analyze(scenario({ metrics: { ttfb: 300, fcp: 1210, lcp: 4230, load: 4300 } }));
    assert.equal(compareReports(a, b).metrics.find((m) => m.id === 'lcp')!.verdict, 'within-noise');
  });
  it('parses and checks budgets', () => {
    assert.deepEqual(parseBudget('lcp=2500,cls<=0.1'), { lcp: 2500, cls: 0.1 });
    assert.deepEqual(parseBudget('{"tbt":300}'), { tbt: 300 });
    assert.throws(() => parseBudget('speed=1'), /Unknown budget metric/);
    const result = checkBudget(analyze(scenario()), { lcp: 2500, fcp: 2000, inp: 200 });
    assert.equal(result.passed, false);
    assert.deepEqual(result.results.map((r) => r.passed), [false, true, false]);
  });
});

describe('renderers', () => {
  const evil = scenario({ url: 'https://evil.example/"><script>alert(1)</script>', finalUrl: 'https://evil.example/<img src=x onerror=alert(1)>' });
  it('escapes page-controlled text in HTML and forbids scripts', () => {
    const html = toHtml(analyze(evil));
    assert.ok(!/<script>alert/i.test(html));
    assert.ok(!/<img src=x/i.test(html));
    assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
    assert.ok(!/<script/i.test(html), 'the report contains no script tags at all');
  });
  it('escapes Markdown', () => {
    const md = toMarkdown(analyze(evil));
    assert.ok(!md.includes('<script>'));
  });
  it('renders the investigation in the terminal', () => {
    const text = toText(analyze(scenario()), { width: 100 });
    assert.match(text, /Probable bottleneck/);
    assert.match(text, /Suggested investigation/);
    assert.match(text, /Network waterfall/);
    assert.ok(!text.includes('\x1b['), 'no colors unless asked');
  });
});

describe('plugins', () => {
  it('runs plugin analyzers and survives failing ones', () => {
    const plugin: AutopsyPlugin = {
      name: 'test-plugin',
      version: '1.0.0',
      analyzers: [
        {
          id: 'always',
          analyze: () => [{ id: 'always', ruleId: 'always', category: 'network', title: 'Plugin finding', explanation: 'x', evidence: [], effects: [], confidence: 0.5, investigation: [] }],
        },
        { id: 'broken', analyze: () => { throw new Error('boom'); } },
      ],
      transformReport: (report) => ({ ...report, headline: `${report.headline} [checked]` }),
    };
    const report = analyze(scenario(), { plugins: [plugin] });
    assert.ok(report.observations.some((f) => f.plugin === 'test-plugin'));
    assert.ok(report.warnings.some((w) => /broken.*boom/.test(w)));
    assert.match(report.headline, /\[checked\]$/);
    assert.deepEqual(report.plugins, [{ name: 'test-plugin', version: '1.0.0', tier: 'community' }]);
  });
});
