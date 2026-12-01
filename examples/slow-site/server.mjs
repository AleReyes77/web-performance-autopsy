#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Alejandro Reyes. Part of Web Performance Autopsy.
/**
 * A deliberately slow demo store ("Aurora Outdoor", fictional) and its fixed version, to see the
 * autopsy work end to end. Zero dependencies; every asset is generated in memory.
 *
 *   node examples/slow-site/server.mjs
 *   → http://127.0.0.1:4800/        the slow page
 *   → http://127.0.0.1:4800/fixed/  the same page after applying the autopsy's advice
 *   → http://localhost:4801/tag.js  a "third-party" tag (another site: localhost ≠ 127.0.0.1)
 *
 * Problems planted in the slow page: slow server response, a 2.8 MB hero image that is oversized and
 * discovered late (its URL comes from an API), render-blocking CSS/JS, a vendor bundle that is mostly
 * unused, a long task, sequential API calls, a blocking third-party tag, layout shifts from an image
 * without dimensions and injected banners, offscreen images loaded eagerly, no compression, no caching.
 */
import { createServer } from 'node:http';
import { crc32, deflateSync, gzipSync } from 'node:zlib';

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 4800);
const TP_PORT = Number(process.env.TP_PORT ?? PORT + 1);
const THIRD_PARTY = `http://localhost:${TP_PORT}`;

// ─── generated assets ──────────────────────────────────────────────────────────────────────────

function png(width, height, noiseMask, seed) {
  let s = seed >>> 0 || 1;
  const rnd = () => {
    s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
    return s;
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const r = rnd();
      raw[o++] = ((x * 180) / width + 40 + (r & noiseMask)) & 255;
      raw[o++] = ((y * 120) / height + 90 + ((r >>> 8) & noiseMask)) & 255;
      raw[o++] = (150 + ((r >>> 16) & noiseMask)) & 255;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A bundle where only a small part runs: hundreds of functions nobody calls (think unused dependencies). */
function vendorBundle(functions) {
  const out = ['/* vendor bundle: ui kit, charts, date utils, polyfills (demo) */'];
  for (let i = 0; i < functions; i++) {
    out.push(
      `function vendorHelper${i}(input, options) { var total = 0; var list = Array.isArray(input) ? input : [input]; ` +
        `for (var k = 0; k < list.length; k++) { total += (list[k] * ${i + 3}) % ${(i % 17) + 5}; } ` +
        `if (options && options.format) { return 'value-' + total.toString(16) + '-${i}'; } return total; }`,
    );
  }
  out.push('window.vendorReady = function () { return vendorHelper1([1, 2, 3]); };');
  return out.join('\n');
}

const longTaskJs = (ms) => `var __end = performance.now() + ${ms}; while (performance.now() < __end) { Math.sqrt(Math.random()); }`;

const assets = {
  heroLarge: png(2200, 1250, 1, 7), // ≈ 2.8 MB
  heroSmall: png(1000, 563, 0, 7), // ≈ 0.1 MB
  gallery: [png(800, 500, 1, 11), png(800, 500, 1, 13)],
  vendorFull: vendorBundle(1700),
  vendorSmall: vendorBundle(20),
};

const CSS_CORE = `*{box-sizing:border-box}body{margin:0;font:16px/1.5 Georgia,serif;color:#1d2a24;background:#f4f1ea}
header{background:#1d3b2f;color:#fff;padding:14px 24px;font:600 18px system-ui}main{max-width:1000px;margin:0 auto;padding:16px}
.hero img{width:100%;height:auto;display:block;border-radius:6px}.promo{background:#f2c94c;padding:30px 16px;margin:12px 0;font:600 18px system-ui}
.banner{background:#c0392b;color:#fff;padding:26px 16px;font:600 16px system-ui}h1{font-size:34px;margin:18px 0 6px}
.products{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}.card{background:#fff;padding:14px;border-radius:6px}
.gallery img{width:100%;height:auto;margin-top:12px}`;
// Plus a pile of rules no page uses (a whole UI framework).
const CSS_FULL = `${CSS_CORE}\n${Array.from({ length: 1400 }, (_, i) => `.u-${i}{margin:${i % 40}px;padding:${i % 24}px;color:#${(i * 7919).toString(16).slice(-6).padStart(6, '0')}}`).join('\n')}`;

const products = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, name: ['Trail tent', 'Rain jacket', 'Headlamp', 'Hiking boots', 'Water filter', 'Sleeping bag'][i], price: 49 + i * 23 }));

// ─── pages ─────────────────────────────────────────────────────────────────────────────────────

const PRODUCT_TEXT = 'Gear for the trail, tested in the field. Free returns for 60 days.';

const slowPage = () => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Aurora Outdoor — demo store (slow)</title>
<link rel="stylesheet" href="/css/styles.css">
<script src="/js/vendor.js"></script>
<script src="/js/app.js"></script>
<script src="${THIRD_PARTY}/tag.js"></script>
</head><body>
<header>Aurora Outdoor</header>
<main>
  <div class="hero" id="hero"></div>
  <h1>Summer trail collection</h1>
  <p>${PRODUCT_TEXT}</p>
  <section class="products" id="products"></section>
  <section class="gallery">
    <img src="/img/gallery-1.png" alt="Gallery 1">
    <img src="/img/gallery-2.png" alt="Gallery 2">
  </section>
</main>
</body></html>`;

const fixedPage = () => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Aurora Outdoor — demo store (fixed)</title>
<link rel="preload" as="image" href="/img/hero-small.png" fetchpriority="high">
<style>${CSS_CORE}</style>
<script src="/fixed/js/vendor.js" defer></script>
<script src="/fixed/js/app.js" defer></script>
</head><body>
<header>Aurora Outdoor</header>
<main>
  <div class="hero"><img src="/img/hero-small.png" width="1000" height="563" alt="Summer trail" fetchpriority="high"></div>
  <div class="promo" id="promo">Free shipping this week</div>
  <h1>Summer trail collection</h1>
  <p>${PRODUCT_TEXT}</p>
  <section class="products" id="products" style="min-height:300px"></section>
  <section class="gallery">
    <img src="/img/gallery-1.png" width="800" height="500" loading="lazy" alt="Gallery 1">
    <img src="/img/gallery-2.png" width="800" height="500" loading="lazy" alt="Gallery 2">
  </section>
</main>
<script>addEventListener('load', function () { setTimeout(function () { var s = document.createElement('script'); s.src = '${THIRD_PARTY}/tag.js?async'; s.async = true; document.body.appendChild(s); }, 1500); });</script>
</body></html>`;

// The slow app: blocks, burns CPU, discovers the hero through an API, chains API calls and injects
// content without reserving space.
const SLOW_APP = `${longTaskJs(260)}
window.vendorReady && window.vendorReady();
document.addEventListener('DOMContentLoaded', function () {
  fetch('/api/hero').then(function (r) { return r.json(); }).then(function (hero) {
    var img = document.createElement('img');
    img.src = hero.url; img.alt = hero.alt;
    document.getElementById('hero').appendChild(img);
  });
  fetch('/api/products').then(function (r) { return r.json(); }).then(function (list) {
    return fetch('/api/reviews').then(function (r) { return r.json(); }).then(function (reviews) {
      var promo = document.createElement('div');
      promo.className = 'promo'; promo.textContent = 'Free shipping this week';
      var main = document.querySelector('main');
      main.insertBefore(promo, main.firstChild);
      document.getElementById('products').innerHTML = list.map(function (p) {
        return '<div class="card"><b>' + p.name + '</b><br>$' + p.price + ' · ' + (reviews[p.id] || 0) + ' reviews</div>';
      }).join('');
    });
  });
});`;

const FIXED_APP = `window.vendorReady && window.vendorReady();
Promise.all([fetch('/api/products?fast').then(function (r) { return r.json(); }), fetch('/api/reviews?fast').then(function (r) { return r.json(); })])
  .then(function (res) {
    document.getElementById('products').innerHTML = res[0].map(function (p) {
      return '<div class="card"><b>' + p.name + '</b><br>$' + p.price + ' · ' + (res[1][p.id] || 0) + ' reviews</div>';
    }).join('');
  });`;

const TAG_JS = `/* third-party marketing tag (demo) */\n${'/* padding: analytics, A/B testing, chat widget */\n'.repeat(900)}
${longTaskJs(180)}
setTimeout(function () {
  if (location.pathname.indexOf('/fixed') === 0) return;
  var b = document.createElement('div');
  b.className = 'banner'; b.textContent = 'Sign up for our newsletter — 10% off!';
  document.body.insertBefore(b, document.body.firstChild);
}, 300);`;

// ─── server ────────────────────────────────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function send(req, res, status, type, body, { cache = 'no-cache', compress = false } = {}) {
  let payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const headers = {
    'Content-Type': type,
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Timing-Allow-Origin': '*',
  };
  if (compress && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    payload = gzipSync(payload);
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  headers['Content-Length'] = payload.length;
  res.writeHead(status, headers);
  res.end(req.method === 'HEAD' ? undefined : payload);
}

const IMMUTABLE = 'public, max-age=31536000, immutable';

const routes = {
  '/': async (req, res) => {
    await sleep(650); // slow server: no cache, heavy template
    send(req, res, 200, 'text/html; charset=utf-8', slowPage());
  },
  '/css/styles.css': async (req, res) => {
    await sleep(300);
    send(req, res, 200, 'text/css', CSS_FULL);
  },
  '/js/vendor.js': async (req, res) => send(req, res, 200, 'text/javascript', assets.vendorFull),
  '/js/app.js': async (req, res) => send(req, res, 200, 'text/javascript', SLOW_APP),
  '/api/hero': async (req, res) => {
    await sleep(600);
    send(req, res, 200, 'application/json', JSON.stringify({ url: '/img/hero.png', alt: 'Summer trail' }));
  },
  '/api/products': async (req, res, url) => {
    await sleep(url.searchParams.has('fast') ? 120 : 900);
    send(req, res, 200, 'application/json', JSON.stringify(products), { compress: url.searchParams.has('fast') });
  },
  '/api/reviews': async (req, res, url) => {
    await sleep(url.searchParams.has('fast') ? 100 : 700);
    send(req, res, 200, 'application/json', JSON.stringify({ 1: 12, 2: 40, 3: 7, 4: 88, 5: 15, 6: 31 }), { compress: url.searchParams.has('fast') });
  },
  '/img/hero.png': async (req, res) => send(req, res, 200, 'image/png', assets.heroLarge),
  '/img/hero-small.png': async (req, res) => send(req, res, 200, 'image/png', assets.heroSmall, { cache: IMMUTABLE }),
  '/img/gallery-1.png': async (req, res) => send(req, res, 200, 'image/png', assets.gallery[0]),
  '/img/gallery-2.png': async (req, res) => send(req, res, 200, 'image/png', assets.gallery[1]),
  '/fixed/': async (req, res) => {
    await sleep(80);
    send(req, res, 200, 'text/html; charset=utf-8', fixedPage(), { compress: true });
  },
  '/fixed/js/vendor.js': async (req, res) => send(req, res, 200, 'text/javascript', assets.vendorSmall, { compress: true, cache: IMMUTABLE }),
  '/fixed/js/app.js': async (req, res) => send(req, res, 200, 'text/javascript', FIXED_APP, { compress: true, cache: IMMUTABLE }),
  '/favicon.ico': async (req, res) => send(req, res, 204, 'image/x-icon', ''),
};

function handler(table) {
  return async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://demo.invalid');
      const route = req.method === 'GET' || req.method === 'HEAD' ? table[url.pathname] : undefined;
      if (!route) return send(req, res, 404, 'text/plain', 'Not found');
      await route(req, res, url);
    } catch {
      if (!res.headersSent) send(req, res, 500, 'text/plain', 'Error');
    }
  };
}

const thirdParty = {
  '/tag.js': async (req, res) => {
    await sleep(250);
    send(req, res, 200, 'text/javascript', TAG_JS);
  },
};

const main = createServer(handler(routes)).listen(PORT, HOST);
const tp = createServer(handler(thirdParty)).listen(TP_PORT, HOST);
await Promise.all([new Promise((r) => main.once('listening', r)), new Promise((r) => tp.once('listening', r))]);
console.log(`Demo store (slow):  http://${HOST}:${PORT}/`);
console.log(`Demo store (fixed): http://${HOST}:${PORT}/fixed/`);
console.log(`Third-party tag:    ${THIRD_PARTY}/tag.js`);
console.log(`Hero image: ${(assets.heroLarge.length / 1e6).toFixed(1)} MB · vendor.js: ${Math.round(assets.vendorFull.length / 1000)} KB`);

const stop = () => {
  main.close();
  tp.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
