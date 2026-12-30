/* Rodoc – njoftimet push për iPhone dhe shfletues. Nuk ruan faqe në cache. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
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
