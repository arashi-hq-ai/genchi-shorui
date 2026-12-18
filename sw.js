// 現地の書類の画面を端末に覚える(電波が無くても開けるように)。中身(案件・署名)はここに入れない
const V = 'genchi-10'; // 画面を直したら上げる(端末の覚えを入れ替えるため)
const FILES = ['./', './index.html', './config.js?v=10', './app.js?v=10', './app.css?v=10'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES))); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // 窓口への頼みは触らない
  if (e.request.mode === 'navigate') {
    // 画面の入口: 電波があれば新しい物(3秒まで)、無ければ覚えた物
    e.respondWith(Promise.race([
      fetch(e.request).then(r => { const cp = r.clone(); caches.open(V).then(c => c.put('./index.html', cp)); return r; }),
      new Promise((_, ng) => setTimeout(ng, 3000))
    ]).catch(() => caches.match('./index.html')));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
