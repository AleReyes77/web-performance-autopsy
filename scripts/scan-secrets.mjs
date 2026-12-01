#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.
/**
 * Zero-dependency secret scanner. Runs before every commit/publish and in CI.
 *
 *   node scripts/scan-secrets.mjs            # files in the working tree (tracked + untracked, not ignored)
 *   node scripts/scan-secrets.mjs --history  # every line ever added in git history
 *
 * It complements (does not replace) TruffleHog and GitHub secret scanning.
 * Exit code 1 when something suspicious is found.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';

const RULES = [
  { name: 'Private key', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY( BLOCK)?-----/ },
  { name: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'GitHub token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { name: 'Slack token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  { name: 'Stripe live key', pattern: /\b[rs]k_live_[A-Za-z0-9]{20,}\b/ },
  { name: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'OpenAI API key', pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/ },
  { name: 'JSON Web Token', pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: 'Connection string with password', pattern: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:/@]+:[^\s@/]{3,}@/i },
  {
    name: 'Hard-coded credential',
    pattern: /\b(?:api[_-]?key|secret|passw(?:or)?d|token|auth[_-]?key)\b\s*[:=]\s*['"]([^'"\s]{16,})['"]/i,
    // Obvious test or placeholder values are fine.
    ignore: (match) => /test|example|dummy|placeholder|changeme|xxxx|your[_-]?/i.test(match[1] ?? ''),
  },
];

const FORBIDDEN_FILES = [/(^|\/)\.env$/, /(^|\/)\.env\.(?!example$)[^/]+$/, /\.(pem|key|p12|pfx)$/i, /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/];
const SKIP = [/^node_modules\//, /\/node_modules\//, /(^|\/)dist\//, /^evidence\//, /^LICENSE$/, /package-lock\.json$/, /\.(png|jpe?g|gif|ico|zip|pdf|woff2?)$/i];
const SELF = 'scripts/scan-secrets.mjs';

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
}

function scanLine(line, where, findings) {
  for (const rule of RULES) {
    const match = rule.pattern.exec(line);
    if (!match || rule.ignore?.(match)) continue;
    findings.push({ where, rule: rule.name, excerpt: line.trim().slice(0, 90).replace(match[0], `${match[0].slice(0, 6)}…`) });
  }
}

function scanWorkingTree() {
  const findings = [];
  const files = git(['ls-files', '--cached', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  for (const file of files) {
    if (FORBIDDEN_FILES.some((p) => p.test(file))) {
      findings.push({ where: file, rule: 'File that should never be committed', excerpt: file });
      continue;
    }
    if (file === SELF || SKIP.some((p) => p.test(file))) continue;
    let text;
    let fd;
    try {
      // One descriptor for size check and read: no stat-then-read race.
      fd = openSync(file, 'r');
      if (fstatSync(fd).size > 5 * 1024 * 1024) continue;
      text = readFileSync(fd, 'utf8');
    } catch {
      continue; // deleted in the working tree
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    text.split(/\r?\n/).forEach((line, i) => scanLine(line, `${file}:${i + 1}`, findings));
  }
  return { findings, scope: `${files.length} files` };
}

function scanHistory() {
  const findings = [];
  const log = git(['log', '--all', '-p', '--no-color', '--format=commit %H']);
  let commit = '';
  let file = '';
  let lines = 0;
  for (const line of log.split('\n')) {
    if (line.startsWith('commit ')) commit = line.slice(7, 19);
    else if (line.startsWith('+++ b/')) file = line.slice(6);
    else if (line.startsWith('+') && !line.startsWith('+++')) {
      lines += 1;
      if (file === SELF || SKIP.some((p) => p.test(file))) continue;
      scanLine(line.slice(1), `${commit} ${file}`, findings);
    }
  }
  return { findings, scope: `${lines} added lines in history` };
}

const history = process.argv.includes('--history');
const { findings, scope } = history ? scanHistory() : scanWorkingTree();
if (findings.length === 0) {
  console.log(`Secret scan: clean (${scope}).`);
} else {
  console.error(`Secret scan: ${findings.length} possible secret(s) found (${scope}):`);
  for (const f of findings) console.error(`  ${f.where}  [${f.rule}]  ${f.excerpt}`);
  console.error('Remove them, rotate any real credential, and rewrite history if it was ever pushed.');
  process.exitCode = 1;
}
