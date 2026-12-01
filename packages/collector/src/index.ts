// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/** @web-performance-autopsy/collector — evidence from a real Chromium browser. */
export { browserArgs, BrowserNotFoundError, candidatePaths, findBrowser, launchBrowser, type Browser, type LaunchOptions } from './browser.js';
export { CdpConnection, CdpError, CdpSession } from './cdp.js';
export { assertCollectableUrl, buildSnapshot, collect, CollectError, mobileUserAgent, reduceRuns, type CollectOptions } from './collect.js';
export { unusedChars, usageByUrl, type CoverageRange, type ScriptCoverage, type ScriptUsage } from './coverage.js';
export { DEVICES, isDevicePreset, isNetworkPreset, NETWORKS, type DevicePreset, type DeviceSettings, type NetworkPreset } from './presets.js';
export { PROBE_SOURCE, PROBE_WORLD } from './probe.js';
