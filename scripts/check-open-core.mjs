#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.
/**
 * Open-core boundary guard. Fails if private or premium code is tracked in this
 * public repository.
 *
 *   node scripts/check-open-core.mjs
 *
 * `.gitignore` keeps `premium/` and `plugins-private/` out by convention; this
 * turns the convention into an enforced invariant that runs before every commit
 * (`npm run check`) and in CI, so the valuable layer cannot leak into the public
 * repository by a stray `git add -f` or a copy-paste into the open core.
 *
 * Exit code 1 when a private path or a premium marker is found.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Paths that must never be tracked in the public repository. */
const FORBIDDEN_PATHS = [/(^|\/)premium\//, /(^|\/)plugins-private\//];

/** A premium plugin copied into the open core would carry this marker. */
const PREMIUM_MARKER = /tier\s*:\s*['"]premium['"]/;

/** Only shipped source is scanned for the marker; docs and examples describe it on purpose. */
const SOURCE = /^packages\/[^/]+\/src\/.*\.(?:ts|js|mjs|cjs)$/;

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\0')
    .filter(Boolean);
}

let files;
try {
  files = trackedFiles();
} catch {
  console.error('check-open-core: not a git repository or git is unavailable.');
  process.exit(1);
}

const problems = [];
for (const file of files) {
  if (FORBIDDEN_PATHS.some((re) => re.test(file))) {
    problems.push(`${file}: private path committed to the public repository`);
    continue;
  }
  if (SOURCE.test(file)) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (PREMIUM_MARKER.test(text)) {
      problems.push(`${file}: premium marker (tier: 'premium') in open-core source`);
    }
  }
}

if (problems.length > 0) {
  console.error('Open-core boundary check failed:');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('\nPremium or private code belongs in the separate private repository.');
  process.exit(1);
}

console.log(`Open-core boundary OK: ${files.length} tracked files, no private or premium code.`);
