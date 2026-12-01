import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXIT, help, run, type Io } from '@web-performance-autopsy/cli';
import type { PageSnapshot } from '@web-performance-autopsy/core';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'autopsy-cli-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function io(overrides: Partial<Io> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    env: {},
    cwd: root,
    isTTY: false,
    columns: 100,
    ...overrides,
  };
  return { io: value, out: () => out.join(''), err: () => err.join('') };
}

describe('cli', () => {
  it('prints help in English and Spanish, and the version', async () => {
    const t = io();
    assert.equal(await run(['--help'], t.io), EXIT.ok);
    assert.match(t.out(), /perf-autopsy analyze/);
    assert.match(help('es'), /descubre por qué una página es lenta/);
    const v = io();
    await run(['--version'], v.io);
    assert.match(v.out(), /^perf-autopsy \d+\.\d+\.\d+/);
  });

  it('analyzes a snapshot in every format', async () => {
    const text = io();
    assert.equal(await run(['analyze', 'examples/fixtures/slow-site.snapshot.json'], text.io), EXIT.ok);
    assert.match(text.out(), /Probable bottleneck\n {2}Hero image: 2\.8 MB/);

    const json = io();
    await run(['analyze', 'examples/fixtures/slow-site.snapshot.json', '--format', 'json'], json.io);
    assert.equal(JSON.parse(json.out()).bottleneck.ruleId, 'heavy-image');

    const out = join(tmp, 'report.html');
    const html = io();
    assert.equal(await run(['analyze', 'examples/fixtures/slow-site.snapshot.json', '--out', out, '--lang', 'es'], html.io), EXIT.ok);
    const page = readFileSync(out, 'utf8');
    assert.match(page, /<html lang="es">/);
    assert.match(page, /Cuello de botella probable/);
  });

  it('accepts HAR and Lighthouse files and a URL-less shortcut', async () => {
    for (const file of ['examples/fixtures/slow-site.har', 'examples/fixtures/slow-site.lighthouse.json']) {
      const t = io();
      assert.equal(await run([file], t.io), EXIT.ok, t.err());
      assert.match(t.out(), /Web Performance Autopsy/);
    }
  });

  it('fails the budget with exit code 1', async () => {
    const t = io();
    assert.equal(await run(['analyze', 'examples/fixtures/slow-site.snapshot.json', '--budget', 'lcp=2500', '--format', 'json'], t.io), EXIT.budget);
    assert.match(t.err(), /budget lcp: \d+ \/ 2500 → FAILED/);
    const ok = io();
    assert.equal(await run(['analyze', 'examples/fixtures/fixed-site.snapshot.json', '--budget', 'lcp=2500,cls=0.1', '--format', 'json'], ok.io), EXIT.ok);
  });

  it('compares before and after', async () => {
    const t = io();
    assert.equal(await run(['compare', 'examples/fixtures/slow-site.snapshot.json', 'examples/fixtures/fixed-site.snapshot.json'], t.io), EXIT.ok);
    assert.match(t.out(), /LCP improved from 6\.\d s to \d+ ms/);
    assert.match(t.out(), /Prediction check/);
  });

  it('loads plugins from a path', async () => {
    const t = io();
    assert.equal(await run(['analyze', 'examples/fixtures/slow-site.snapshot.json', '--plugin', './examples/plugins/risky-cdns.mjs', '--format', 'json'], t.io), EXIT.ok, t.err());
    assert.deepEqual(JSON.parse(t.out()).plugins, [{ name: 'risky-cdns', version: '1.0.0', tier: 'community' }]);
    const bad = io();
    assert.equal(await run(['analyze', 'examples/fixtures/slow-site.snapshot.json', '--plugin', './nope.mjs'], bad.io), EXIT.usage);
  });

  it('collects URLs through the injected collector and saves the snapshot', async () => {
    const fake = JSON.parse(readFileSync(join(root, 'examples/fixtures/fixed-site.snapshot.json'), 'utf8')) as PageSnapshot;
    let seen: unknown;
    const saved = join(tmp, 'snap.json');
    const t = io({ collect: async (url, options) => ((seen = { url, device: options.device, runs: options.runs }), fake) });
    assert.equal(await run(['analyze', 'https://example.com', '--device', 'desktop', '--runs', '3', '--save-snapshot', saved], t.io), EXIT.ok, t.err());
    assert.deepEqual(seen, { url: 'https://example.com/', device: 'desktop', runs: 3 });
    assert.equal(JSON.parse(readFileSync(saved, 'utf8')).schemaVersion, 1);
  });

  it('rejects bad input with exit code 2', async () => {
    const cases = [
      ['analyze', 'missing.json'],
      ['analyze', 'package.json'],
      ['analyze', 'examples/fixtures/slow-site.snapshot.json', '--format', 'pdf'],
      ['analyze', 'https://example.com', '--device', 'tablet'],
      ['analyze', 'examples/fixtures/slow-site.snapshot.json', '--wat'],
      ['frobnicate'],
    ];
    for (const args of cases) {
      const t = io({ collect: async () => { throw new Error('should not collect'); } });
      assert.equal(await run(args, t.io), EXIT.usage, args.join(' '));
      assert.match(t.err(), /^perf-autopsy: /);
    }
  });
});
