const CACHE_NAME = "jarvis-pwa-v24";

const APP_SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/tokens.css",
  "./css/layout.css",
  "./css/chat.css",
  "./css/workspace.css",
  "./css/theme.css",
  "./js/app.js",
  "./js/state.js",
  "./js/sync.js",
  "./js/ui.js",
  "./js/hud.js",
  "./js/voice.js",
  "./js/chat.js",
  "./js/workspace.js",
  "./js/skills.js",
  "./js/vault.js",
  "./js/markdown.js",
  "./js/files.js",
  "./js/vault-api.js",
  "./js/date-parser.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return Promise.resolve();
          })
        )
      )
      .then(() => self.clients.claim())
  );
});

function isApiRequest(request) {
  const url = new URL(request.url);
  if (url.hostname.includes("workers.dev")) return true;
  if (
    request.headers.has("Authorization") ||
    request.headers.has("X-Vault-Key") ||
    request.headers.has("X-Sync-Passphrase")
  ) {
    return true;
  }
  return (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/workspace") ||
    url.pathname.startsWith("/auth") ||
    url.pathname.startsWith("/vault") ||
    url.pathname.startsWith("/study-vault") ||
    url.pathname.startsWith("/sync") ||
    url.pathname.startsWith("/diagnostics") ||
    url.pathname.startsWith("/transcribe") ||
    url.pathname.startsWith("/vision") ||
    url.pathname.startsWith("/media") ||
    url.pathname.startsWith("/upload") ||
    url.pathname.startsWith("/confirm-tool")
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Never serve cached responses for live vision/transcription or third-party CDN modules
  if (
    url.pathname.startsWith("/vision") ||
    url.pathname.startsWith("/transcribe") ||
    url.hostname.endsWith("cdn.jsdelivr.net") ||
    url.hostname.endsWith("cdnjs.cloudflare.com")
  ) {
    return;
  }

  // Network-first for API requests
  if (isApiRequest(request)) {
    event.respondWith(
      fetch(request)
        .then((response) => response)
        .catch(() =>
          new Response(JSON.stringify({ error: "Offline", offline: true }), {
            status: 503,
            headers: { "Content-Type": "application/json" }
          })
        )
    );
    return;
  }

  // Cache-first for same-origin static app-shell assets
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            if (response && response.status === 200 && response.type === "basic") {
              const clone = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)).catch(() => {});
            }
            return response;
          })
          .catch(() => {
            if (request.mode === "navigate") {
              return caches.match("./index.html");
            }
            return new Response("Offline", { status: 503 });
          });
      })
    );
  }
});
