// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

import type { Analyzer } from '../types.js';
import { slowApi, sequentialApi } from './api.js';
import { heavyImages, lcpLazyLoaded, lcpPriority } from './images.js';
import { duplicateJavaScript, mainThreadBlocking, unusedJavaScript } from './javascript.js';
import { layoutShifts } from './layout.js';
import { bandwidthContention, cachePolicy, lcpLateDiscovery, uncompressedText } from './network.js';
import { domSize, renderBlockingCss, renderBlockingJs, webFonts } from './rendering.js';
import { connectionSetup, redirects, slowServerResponse } from './server.js';
import { thirdParties } from './thirdparty.js';

/** Built-in analyzers, in the order they run. Plugins add theirs after these. */
export const BUILT_IN_ANALYZERS: readonly Analyzer[] = [
  slowServerResponse,
  redirects,
  connectionSetup,
  renderBlockingJs,
  renderBlockingCss,
  webFonts,
  heavyImages,
  lcpLazyLoaded,
  lcpPriority,
  lcpLateDiscovery,
  bandwidthContention,
  mainThreadBlocking,
  unusedJavaScript,
  duplicateJavaScript,
  thirdParties,
  slowApi,
  sequentialApi,
  layoutShifts,
  uncompressedText,
  cachePolicy,
  domSize,
];

export { imageWaste } from './images.js';
export { diagnoseShift } from './layout.js';
export { libraryKey, taskTimeIn } from './javascript.js';
export { entityOf, summarizeThirdParties } from './thirdparty.js';
