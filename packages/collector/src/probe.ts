// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.

/**
 * In-page probe. Installed before any page script runs, in an isolated world (the page cannot see or
 * tamper with it). It buffers the browser's own performance entries — paint, LCP, layout shifts, long
 * tasks and long animation frames — and, on request, describes the images and the DOM.
 *
 * Plain ES2019 on purpose: it runs inside arbitrary pages. It only reads; it never changes the page.
 */
export const PROBE_WORLD = 'perf-autopsy-probe';

export const PROBE_SOURCE = String.raw`(function () {
  'use strict';
  if (globalThis.__perfAutopsyProbe) return;
  var state = { lcp: [], shifts: [], tasks: [], frames: [], supported: {} };

  function selectorOf(el) {
    if (!el || el.nodeType !== 1) return undefined;
    var parts = [];
    var node = el;
    for (var depth = 0; node && node.nodeType === 1 && depth < 4; depth++) {
      var part = node.tagName.toLowerCase();
      if (node.id) { parts.unshift(part + '#' + node.id); break; }
      var cls = (node.getAttribute('class') || '').trim().split(/ +/).filter(Boolean).slice(0, 2);
      if (cls.length) part += '.' + cls.join('.');
      var parent = node.parentElement;
      if (parent) {
        var same = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === node.tagName; });
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      node = parent;
    }
    return parts.join(' > ').slice(0, 300);
  }
  function rect(r) {
    return r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : undefined;
  }
  function observe(type, fn) {
    try {
      new PerformanceObserver(function (list) { list.getEntries().forEach(fn); }).observe({ type: type, buffered: true });
      state.supported[type] = true;
    } catch (e) { state.supported[type] = false; }
  }

  observe('largest-contentful-paint', function (e) {
    var el = e.element;
    state.lcp.push({
      time: e.renderTime || e.loadTime || e.startTime,
      size: e.size,
      url: e.url || undefined,
      tag: el ? el.tagName : undefined,
      selector: selectorOf(el)
    });
  });
  observe('layout-shift', function (e) {
    state.shifts.push({
      time: e.startTime,
      value: e.value,
      hadRecentInput: e.hadRecentInput,
      sources: (e.sources || []).slice(0, 5).map(function (s) {
        return { selector: selectorOf(s.node), tag: s.node && s.node.nodeType === 1 ? s.node.tagName : undefined, previousRect: rect(s.previousRect), currentRect: rect(s.currentRect) };
      })
    });
  });
  observe('longtask', function (e) {
    state.tasks.push({ start: e.startTime, duration: e.duration });
  });
  observe('long-animation-frame', function (e) {
    state.frames.push({
      start: e.startTime,
      duration: e.duration,
      scripts: (e.scripts || []).map(function (s) {
        return { url: s.sourceURL || '', start: s.startTime, duration: s.duration, invoker: s.invoker || '' };
      })
    });
  });

  function images() {
    var out = [];
    var vh = innerHeight, vw = innerWidth;
    var list = document.images;
    for (var i = 0; i < list.length && out.length < 300; i++) {
      var img = list[i];
      var src = img.currentSrc || img.src;
      if (!src || src.indexOf('data:') === 0) continue;
      var r = img.getBoundingClientRect();
      var style = getComputedStyle(img);
      var hasAttrs = img.hasAttribute('width') && img.hasAttribute('height');
      out.push({
        url: src,
        selector: selectorOf(img),
        naturalWidth: img.naturalWidth || undefined,
        naturalHeight: img.naturalHeight || undefined,
        displayWidth: Math.round(r.width) || undefined,
        displayHeight: Math.round(r.height) || undefined,
        loading: img.getAttribute('loading') === 'lazy' ? 'lazy' : img.getAttribute('loading') === 'eager' ? 'eager' : undefined,
        fetchPriority: ['high', 'low', 'auto'].indexOf(img.getAttribute('fetchpriority')) >= 0 ? img.getAttribute('fetchpriority') : undefined,
        hasDimensions: !!(hasAttrs || (style.aspectRatio && style.aspectRatio !== 'auto')),
        inViewport: r.width > 0 && r.height > 0 && r.top < vh && r.bottom > 0 && r.left < vw && r.right > 0
      });
    }
    return out;
  }

  function domStats() {
    var nodes = document.getElementsByTagName('*').length;
    var depth = 0;
    var walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
    var count = 0;
    while (walker.nextNode() && count < 20000) {
      count++;
      var d = 0;
      for (var n = walker.currentNode; n && d < 500; n = n.parentNode) d++;
      if (d > depth) depth = d;
    }
    return { nodes: nodes, depth: depth };
  }

  Object.defineProperty(globalThis, '__perfAutopsyProbe', {
    enumerable: false,
    value: {
      collect: function () {
        var nav = performance.getEntriesByType('navigation')[0];
        var paints = performance.getEntriesByType('paint');
        var fcp = paints.filter(function (p) { return p.name === 'first-contentful-paint'; })[0];
        var resources = performance.getEntriesByType('resource').map(function (r) {
          return { url: r.name, renderBlockingStatus: r.renderBlockingStatus, initiatorType: r.initiatorType };
        });
        return {
          href: location.href,
          userAgent: navigator.userAgent,
          viewport: { width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio },
          navigation: nav ? {
            fetchStart: nav.fetchStart, requestStart: nav.requestStart, responseStart: nav.responseStart,
            domContentLoaded: nav.domContentLoadedEventStart, load: nav.loadEventStart, redirectCount: nav.redirectCount
          } : undefined,
          fcp: fcp ? fcp.startTime : undefined,
          lcp: state.lcp, shifts: state.shifts, tasks: state.tasks, frames: state.frames,
          supported: state.supported,
          resources: resources,
          images: images(),
          dom: domStats()
        };
      }
    }
  });
})();`;
