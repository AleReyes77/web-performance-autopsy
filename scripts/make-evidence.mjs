#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.
/**
 * Builds a copyright evidence bundle for the current commit:
 *
 *   evidence/web-performance-autopsy-<version>-<commit>.zip           source code exactly as committed (git archive)
 *   evidence/web-performance-autopsy-<version>-<commit>.MANIFEST.txt  SHA-256 of the zip and of every file, commit data
 *
 * Use it for a copyright registration (e.g. Registro de la Propiedad Intelectual, MIFIC,
 * Nicaragua) or a timestamping/notary service. See docs/legal/PROTECCION.es.md.
 * The evidence/ folder is git-ignored.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const commit = git('rev-parse', 'HEAD');
const short = commit.slice(0, 12);
const dirty = git('status', '--porcelain');
if (dirty) {
  console.warn('Warning: uncommitted changes are NOT included. The bundle reflects the last commit only.');
}

const base = `web-performance-autopsy-${pkg.version}-${short}`;
mkdirSync('evidence', { recursive: true });
const zipPath = join('evidence', `${base}.zip`);
execFileSync('git', ['archive', '--format=zip', `--prefix=${base}/`, '-o', zipPath, commit]);
const zipHash = sha256(readFileSync(zipPath));

const files = git('ls-tree', '-r', '--name-only', commit).split('\n').filter(Boolean);
const fileHashes = files.map((file) => {
  const content = execFileSync('git', ['show', `${commit}:${file}`]);
  return `${sha256(content)}  ${file}`;
});

const manifest = [
  'WEB PERFORMANCE AUTOPSY — SOURCE CODE EVIDENCE MANIFEST',
  '',
  `Work:            Web Performance Autopsy — causal web performance analysis (software)`,
  `Author:          ${pkg.author}`,
  `Version:         ${pkg.version}`,
  `License:         ${pkg.license} (open core); trademarks not licensed`,
  `Repository:      ${pkg.repository?.url ?? ''}`,
  `Commit:          ${commit}`,
  `Commit date:     ${git('show', '-s', '--format=%cI', commit)}`,
  `Commit signed:   ${git('show', '-s', '--format=%G?', commit) === 'N' ? 'no' : 'yes'}`,
  `Generated (UTC): ${new Date().toISOString()}`,
  '',
  `Archive:         ${base}.zip`,
  `Archive SHA-256: ${zipHash}`,
  '',
  `Files (${files.length}), SHA-256:`,
  ...fileHashes,
  '',
].join('\n');

const manifestPath = join('evidence', `${base}.MANIFEST.txt`);
writeFileSync(manifestPath, manifest);
console.log(`Evidence bundle created:\n  ${zipPath}\n  ${manifestPath}\nArchive SHA-256: ${zipHash}`);
