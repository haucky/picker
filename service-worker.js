'use strict';

// Version erhöhen, wenn sich die App-Shell ändert.
const CACHE = 'vault-picker-v151';
// ONNX Runtime Web für die Transkription (features/lecture.js) von jsDelivr – versionierte URLs, ändern sich nie;
// eigener Cache, damit die Transkription auch offline startet. Das Sprachmodell speichert die Engine selbst (OPFS).
const CDN = 'vault-picker-cdn-v1';
const SHELL = [
  './',
  './index.html',
  './help.html',
  './style.css',
  './app.js',
  './core.js',
  './features/dom.js',
  './features/meditation.js',
  './features/deckmenu.js',
  './features/slides.js',
  './features/pdfmark.js',
  './features/slidefiles.js',
  './features/vlcheck.js',
  './features/cardask.js',
  './features/cardchat.js',
  './features/home.js',
  './features/qeditor.js',
  './features/conflicts.js',
  './features/backup.js',
  './features/rename.js',
  './features/reviewai.js',
  './features/typography.js',
  './features/collection.js',
  './features/peek.js',
  './features/similar.js',
  './features/swarm.js',
  './features/related.js',
  './features/highlight.js',
  './features/diarywrite.js',
  './features/diaryentries.js',
  './features/search.js',
  './features/finder.js',
  './features/tagging.js',
  './features/study.js',
  './features/studydoc.js',
  './features/review.js',
  './features/srs.js',
  './features/fsrs.js',
  './features/fsrstrain.js',
  './features/markdown.js',
  './features/sync.js',
  './features/theme.js',
  './features/editor.js',
  './features/spell.js',
  './features/image.js',
  './features/export.js',
  './features/llm.js',
  './features/secret.js',
  './features/mermaid.js',
  './features/aidiagram.js',
  './features/aicorrect.js',
  './features/prompts.js',
  './features/tags.js',
  './features/diary.js',
  './features/streams.js',
  './features/streamsdoc.js',
  './vendor/fonts/lmroman10-regular.woff2',
  './vendor/fonts/lmroman10-bold.woff2',
  './vendor/fonts/lmroman10-italic.woff2',
  './vendor/fonts/lmroman10-bolditalic.woff2',
  './vendor/fonts/lmmono10-regular.woff2',
  './vendor/codemirror.js',
  './vendor/pele.js', // Mermaid-Diagramme, auch offline
  './vendor/pdfjs/pdf.js', // Folien-Ansicht; Schriften/Decoder daneben landen beim ersten Gebrauch im Cache
  './vendor/pdfjs/pdf.worker.js',
  './features/lecture.js',
  './features/lectureaudio.js',
  ...['align', 'asr', 'decode', 'engine', 'engine_worker', 'fbank', 'features', 'gpu_decoder', 'host', 'live',
    'modelstore', 'ort', 'ortlock', 'rpc', 'speaker', 'tokenizer', 'types', 'usage'].map((f) => `./vendor/earshot/${f}.js`),
  './vendor/earshot/assets/mel_filters.bin',
  './vendor/earshot/assets/tokenizer.json',
  './vendor/earshot/assets/ctc_tokenizer.json',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' – am HTTP-Cache des Browsers vorbei (GitHub Pages erlaubt 10 Min.), sonst landen alte Dateien
  // im neuen Cache.
  event.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // nur eigene alte Caches löschen (nicht den der Transkriptions-Engine, siehe vendor/earshot/modelstore.js)
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('vault-picker-') && k !== CACHE && k !== CDN).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Stale-while-revalidate: sofort aus dem Cache (offline-fähig), im Hintergrund aktualisieren.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.host === 'cdn.jsdelivr.net' && url.pathname.startsWith('/npm/onnxruntime-web@')) {
    event.respondWith(caches.open(CDN).then(async (c) => {
      const hit = await c.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) c.put(req, res.clone()).catch(() => {});
      return res;
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const lookup = req.mode === 'navigate' ? './index.html' : req;
    const cached = await cache.match(lookup, { ignoreSearch: true });
    const network = fetch(req, { cache: 'no-cache' }) // beim Server nachfragen (ETag), nicht den HTTP-Cache nehmen
      .then((res) => {
        if (res.ok) cache.put(req.mode === 'navigate' ? './index.html' : req, res.clone());
        return res;
      })
      .catch(() => cached);
    if (cached) {
      event.waitUntil(network);
      return cached;
    }
    return (await network) || Response.error();
  })());
});
