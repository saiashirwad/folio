// Never cache private conversations, responses, or a stale application shell.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);
self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Folio</title><main style="font:17px/1.5 system-ui;max-width:32rem;padding:8vh 6vw;margin:auto"><h1>Folio</h1><p>Can’t reach your computer. Check that Folio is running and both devices are connected to Tailscale.</p><a href="/">Try again</a></main>`,
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        ),
    ),
  );
});
