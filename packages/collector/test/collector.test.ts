import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertCollectableUrl,
  browserArgs,
  BrowserNotFoundError,
  candidatePaths,
  CdpConnection,
  collect,
  CollectError,
  findBrowser,
  mobileUserAgent,
  reduceRuns,
  unusedChars,
  usageByUrl,
} from '@web-performance-autopsy/collector';
import { analyze, type PageSnapshot } from '@web-performance-autopsy/core';

describe('coverage', () => {
  it('counts characters whose innermost range never ran', () => {
    // script [0,1000) ran; function A [100,400) never called; inside a used function B [500,900) a block [600,700) never ran
    const usage = unusedChars({
      url: 'https://a.com/x.js',
      functions: [
        { ranges: [{ startOffset: 0, endOffset: 1000, count: 1 }] },
        { ranges: [{ startOffset: 100, endOffset: 400, count: 0 }] },
        { ranges: [{ startOffset: 500, endOffset: 900, count: 3 }, { startOffset: 600, endOffset: 700, count: 0 }] },
      ],
    });
    assert.deepEqual(usage, { url: 'https://a.com/x.js', totalChars: 1000, unusedChars: 400 });
  });
  it('ignores inline and non-http scripts', () => {
    const map = usageByUrl([
      { url: '', functions: [{ ranges: [{ startOffset: 0, endOffset: 10, count: 0 }] }] },
      { url: 'chrome-extension://x/y.js', functions: [{ ranges: [{ startOffset: 0, endOffset: 10, count: 0 }] }] },
      { url: 'https://a.com/z.js', functions: [{ ranges: [{ startOffset: 0, endOffset: 10, count: 0 }] }] },
    ]);
    assert.deepEqual([...map.keys()], ['https://a.com/z.js']);
  });
});

describe('safety', () => {
  it('only accepts http(s) URLs without credentials', () => {
    assert.equal(assertCollectableUrl('https://example.com'), 'https://example.com/');
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', 'data:text/html,hi', 'not a url', 'https://user:pass@example.com/']) {
      assert.throws(() => assertCollectableUrl(bad), CollectError, bad);
    }
  });
  it('keeps the browser sandbox on unless asked, and never opens a debugging port', () => {
    const args = browserArgs('/tmp/profile');
    assert.ok(args.includes('--remote-debugging-pipe'));
    assert.ok(!args.some((a) => a.startsWith('--remote-debugging-port')));
    assert.ok(!args.includes('--no-sandbox'));
    assert.ok(browserArgs('/tmp/p', { noSandbox: true }).includes('--no-sandbox'));
  });
  it('finds browsers per platform and reports a missing one clearly', () => {
    assert.ok(candidatePaths('win32', { PROGRAMFILES: 'C:\\PF' }).some((p) => p.endsWith('msedge.exe')));
    assert.ok(candidatePaths('linux', {}).includes('/usr/bin/google-chrome'));
    assert.throws(() => findBrowser('/nope/chrome', {}, () => false), BrowserNotFoundError);
    assert.equal(findBrowser(undefined, { AUTOPSY_BROWSER: '/opt/edge' }, (p) => p === '/opt/edge'), '/opt/edge');
  });
  it('builds an Android user agent from the browser version', () => {
    assert.match(mobileUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36 Edg/131.0')!, /Android.*Chrome\/131\.0\.0\.0 Mobile/);
  });
});

describe('DevTools pipe protocol', () => {
  function pipe() {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const conn = new CdpConnection(toBrowser, fromBrowser, 200);
    return { conn, toBrowser, fromBrowser };
  }
  it('matches responses to requests across split NUL-delimited chunks', async () => {
    const { conn, toBrowser, fromBrowser } = pipe();
    toBrowser.setEncoding('utf8');
    const sent: string[] = [];
    toBrowser.on('data', (d: string) => sent.push(d));
    const result = conn.send('Browser.getVersion');
    await new Promise((r) => setImmediate(r));
    assert.match(sent.join(''), /"method":"Browser.getVersion"/);
    assert.ok(sent.join('').endsWith('\0'));
    const events: unknown[] = [];
    conn.on('Page.loadEventFired', (p) => events.push(p));
    fromBrowser.write('{"method":"Page.loadEventFired","params":{"timestamp":1}}\0{"id":1,"res');
    fromBrowser.write('ult":{"product":"Edge/131"}}\0');
    assert.deepEqual(await result, { product: 'Edge/131' });
    assert.deepEqual(events, [{ timestamp: 1 }]);
    conn.dispose();
  });
  it('rejects protocol errors, timeouts and calls after close', async () => {
    const { conn, fromBrowser } = pipe();
    const failing = conn.send('Nope.method');
    fromBrowser.write('{"id":1,"error":{"message":"not found"}}\0');
    await assert.rejects(failing, /not found/);
    await assert.rejects(conn.send('Slow.method'), /timed out/);
    conn.dispose();
    await assert.rejects(conn.send('After.close'), /closed/);
  });
});

describe('runs', () => {
  it('keeps the median run and every sample', () => {
    const snap = (lcp: number): PageSnapshot => ({ schemaVersion: 1, url: 'https://a.com/', source: 'browser', metrics: { lcp, ttfb: 100 }, resources: [] });
    const reduced = reduceRuns([snap(3000), snap(5000), snap(4000)]);
    assert.equal(reduced.metrics.lcp, 4000);
    assert.deepEqual(reduced.metricSamples?.lcp, [3000, 5000, 4000]);
    assert.equal(reduced.runs, 3);
  });
});

/** End to end with a real Chromium browser against the demo store. Skipped when no browser is installed. */
describe('live collection (real browser)', () => {
  let browserFound = true;
  try {
    findBrowser();
  } catch {
    browserFound = false;
  }
  const skip = !browserFound || process.env.AUTOPSY_SKIP_BROWSER === '1' ? 'no Chromium-based browser available' : false;

  it('collects the slow demo store and finds the hero image', { skip, timeout: 120_000 }, async () => {
    const port = 4900 + Math.floor(Math.random() * 80) * 2;
    const server = spawn(process.execPath, [fileURLToPath(new URL('../../../examples/slow-site/server.mjs', import.meta.url))], {
      env: { ...process.env, PORT: String(port), TP_PORT: String(port + 1) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.stdout!.on('data', (c) => String(c).includes('Hero image') && resolve());
        server.once('exit', () => reject(new Error('demo server exited')));
      });
      const snapshot = await collect(`http://127.0.0.1:${port}/`, {
        device: 'desktop',
        noSandbox: process.env.AUTOPSY_NO_SANDBOX === '1',
      });
      assert.equal(snapshot.source, 'browser');
      assert.ok(snapshot.metrics.lcp! > snapshot.metrics.fcp!, 'LCP after FCP');
      assert.equal(snapshot.lcpElement?.kind, 'image');
      assert.ok(snapshot.resources.some((r) => r.url.endsWith('/js/vendor.js') && (r.unusedBytes ?? 0) > 300_000), 'coverage measured');
      assert.ok(snapshot.resources.some((r) => r.renderBlocking === 'yes'), 'render-blocking status read from the page');
      assert.ok((snapshot.layoutShifts ?? []).length > 0, 'layout shifts recorded');
      const report = analyze(snapshot);
      assert.equal(report.bottleneck?.ruleId, 'heavy-image');
    } finally {
      server.kill();
    }
  });
});
