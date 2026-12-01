#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.
// Removes build output so the next build starts from scratch.
import { rmSync } from 'node:fs';

for (const pkg of ['core', 'collector', 'cli']) {
  rmSync(new URL(`../packages/${pkg}/dist`, import.meta.url), { recursive: true, force: true });
}
console.log('Removed packages/*/dist');
