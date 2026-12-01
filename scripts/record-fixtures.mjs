#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.
/**
 * Re-records the example snapshots from the demo store with a real browser:
 *
 *   npm run build && npm run fixtures:record
 *
 * Starts examples/slow-site/server.mjs on spare ports, collects the slow and the fixed page
 * (desktop, cable network, 3 runs each) and writes examples/fixtures/*.snapshot.json.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { collect } from '../packages/collector/dist/index.js';

const PORT = Number(process.env.FIXTURE_PORT ?? 4810);
const runs = Number(process.env.FIXTURE_RUNS ?? 3);

const server = spawn(process.execPath, ['examples/slow-site/server.mjs'], {
  env: { ...process.env, PORT: String(PORT), TP_PORT: String(PORT + 1) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  server.stdout.on('data', (chunk) => String(chunk).includes('Hero image') && resolve());
  server.once('exit', (code) => reject(new Error(`demo server exited (${code})`)));
});

try {
  for (const [name, path] of [['slow-site', '/'], ['fixed-site', '/fixed/']]) {
    const snapshot = await collect(`http://127.0.0.1:${PORT}${path}`, {
      device: 'desktop',
      runs,
      onProgress: (m) => console.error(`[${name}] ${m}`),
    });
    writeFileSync(`examples/fixtures/${name}.snapshot.json`, `${JSON.stringify(snapshot, null, 1)}\n`);
    console.error(`[${name}] written examples/fixtures/${name}.snapshot.json`);
  }
} finally {
  server.kill();
}
