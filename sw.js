/* Norload service worker: gjør appen installerbar og brukbar uten nett.
   - Sider (index.html): nettverk først, så oppdateringer kommer med en gang; lagret kopi bare når nettet mangler.
   - Egne statiske filer (manifest, ikoner): lagret kopi først, oppdateres i bakgrunnen.
   - Alt annet (Supabase, API-er, kartfliser, ruter, andre domener) går rett til nettet og lagres ikke. */
'use strict';
const VERSION = 'v1';
const CACHE = 'norload-shell-' + VERSION;
const SHELL = ['./', './index.html', './manifest.webmanifest', './apple-touch-icon.png',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-192.png', './icons/icon-maskable-512.png', './icons/icon.svg', './icons/icon-maskable.svg', './apple-touch-icon.svg'];
const STATIC = /\/(manifest\.webmanifest|apple-touch-icon\.(png|svg)|icons\/[\w.-]+\.(png|svg))$/;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('norload-shell-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res && res.ok && res.type === 'basic') cache.put('./index.html', res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = (await cache.match('./index.html')) || (await cache.match('./'));
    if (hit) return hit;
    return new Response('<!DOCTYPE html><html lang="nb"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Norload – uten nett</title><body style="font:16px system-ui;padding:32px;background:#163a6b;color:#fff"><h1>Ingen nettforbindelse</h1><p>Norload trenger nett for å laste. Prøv igjen når du er tilkoblet.</p></body></html>', { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}
async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  const net = fetch(req).then(res => { if (res && res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => {}); return res; }).catch(() => null);
  if (hit) { net; return hit; }
  const res = await net;
  return res || Response.error();
}
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url; try { url = new URL(req.url); } catch (x) { return; }
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') { e.respondWith(networkFirst(req)); return; }
  if (STATIC.test(url.pathname)) { e.respondWith(staleWhileRevalidate(req)); return; }
});
