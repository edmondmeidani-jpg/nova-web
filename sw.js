/* Rodoc – njoftimet push dhe hapja e shpejtë (ruan faqen dhe fotot në telefon). */
const CV = "rodoc-v38";
self.addEventListener("install", (e) => { self.skipWaiting(); e.waitUntil(caches.open(CV).then((c) => c.addAll(["./", "./index.html"]).catch(() => {}))); });
self.addEventListener("activate", (e) => e.waitUntil((async () => { for (const k of await caches.keys()) if (k !== CV) await caches.delete(k); await self.clients.claim(); })()));
self.addEventListener("fetch", (e) => {
  const r = e.request; if (r.method !== "GET") return; const u = new URL(r.url);
  if (u.origin !== self.location.origin || /\.apk$|sw\.js$/.test(u.pathname)) return;
  const nav = r.mode === "navigate" || /\/(index\.html)?$/.test(u.pathname);
  if (nav) { // faqja: nga interneti nëse vjen shpejt, përndryshe nga telefoni
    e.respondWith((async () => { const c = await caches.open(CV);
      const net = fetch(r).then((res) => { if (res.ok) c.put("./index.html", res.clone()); return res; });
      const old = await c.match("./index.html");
      if (!old) return net;
      return Promise.race([net.catch(() => old), new Promise((ok) => setTimeout(() => ok(old), 1800))]); })());
    return; }
  if (/\.(webp|png|jpg|jpeg|svg|m4a|mp3|woff2?|js|css|json|webmanifest)$/.test(u.pathname)) { // fotot/tingujt: menjëherë nga telefoni, rifreskohen në sfond
    e.respondWith((async () => { const c = await caches.open(CV); const old = await c.match(r);
      const net = fetch(r).then((res) => { if (res.ok && res.type === "basic") c.put(r, res.clone()); return res; }).catch(() => old);
      return old || net; })());
  }
});
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: "Rodoc", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "Rodoc", {
    body: d.body || "", icon: "img/nova-icon-512.png", badge: "img/nova-icon.png", tag: /^(call|miss)/.test(d.kind || "") ? (d.tag || undefined) : (d.tag ? d.tag + "_" + Date.now() : undefined), renotify: !!d.tag, requireInteraction: /^(call|miss)/.test(d.kind || ""), data: d
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  const url = "./?n=" + encodeURIComponent(d.kind || "") + "&f=" + encodeURIComponent(d.from || "") + (d.room ? "&r=" + encodeURIComponent(d.room) : "");
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { try { c.postMessage({ rodocOpen: d }); return c.focus(); } catch (_) {} }
    return self.clients.openWindow(url);
  }));
});
