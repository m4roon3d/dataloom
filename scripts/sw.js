// dataloom's service worker. scripts/build-sw.mjs fills in the two values below
// after every production build, so a new build always means a new worker.
const VERSION = "__VERSION__";
const FILES = __FILES__; // [path relative to the scope, content hash]
const ENGINE = __ENGINE__; // { path: content hash } for the large DuckDB files

const SHELL = `dataloom-shell-${VERSION}`;
const ENGINES = "dataloom-engine";
const scope = new URL(self.registration.scope);
const at = (path) => new URL(path, scope).href;
const engineKey = (path) => at(`${path}?v=${ENGINE[path]}`);

/** Copy files that did not change out of older caches, and download the rest. */
async function fillShell() {
  const shell = await caches.open(SHELL);
  const old = await Promise.all((await caches.keys()).filter((k) => k.startsWith("dataloom-shell-") && k !== SHELL).map((k) => caches.open(k)));
  const todo = [...FILES];
  const one = async () => {
    for (let f = todo.pop(); f; f = todo.pop()) {
      const key = at(`${f[0]}?v=${f[1]}`);
      let res;
      for (const c of old) res ||= await c.match(key);
      if (!res) {
        res = await fetch(at(f[0]), { cache: "no-cache" });
        if (!res.ok) throw new Error(`${f[0]} answered ${res.status}`);
        // A redirected response cannot be used to answer a navigation later.
        if (res.redirected) res = new Response(await res.blob(), { headers: res.headers });
      }
      await shell.put(key, res);
    }
  };
  await Promise.all(Array.from({ length: 8 }, one));
}

const HASH = new Map(FILES);
const fromShell = async (path) => (HASH.has(path) ? (await caches.open(SHELL)).match(at(`${path}?v=${HASH.get(path)}`)) : undefined);

/** Save an engine file unless it is saved already. Resolves to the saved copy. */
async function keep(path) {
  const cache = await caches.open(ENGINES);
  const key = engineKey(path);
  const hit = await cache.match(key);
  if (hit) return hit;
  const save = async (how) => {
    const res = await fetch(at(path), { cache: how });
    if (!res.ok) throw new Error(`${path} answered ${res.status}`);
    await cache.put(key, res);
  };
  // Usually the browser still has the copy the page just downloaded. If that one is busy, get another.
  await save("default").catch(() => save("no-store"));
  return cache.match(key);
}
const engine = (path) => keep(path).catch(() => fetch(at(path))); // no room to save it: still run online

self.addEventListener("install", (e) => e.waitUntil(fillShell()));

self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k.startsWith("dataloom-shell-") && k !== SHELL) await caches.delete(k);
      const cache = await caches.open(ENGINES);
      const current = new Set(Object.keys(ENGINE).map(engineKey));
      for (const r of await cache.keys()) if (!current.has(r.url)) await cache.delete(r);
      await self.clients.claim();
    })(),
  ),
);

self.addEventListener("message", (e) => {
  if (e.data === "activate") e.waitUntil(self.skipWaiting());
  // A page that already runs this build's scripts has nothing to reload for.
  if (e.data && e.data.scripts) e.ports[0].postMessage(e.data.scripts.every((u) => HASH.has(decodeURIComponent(new URL(u).pathname.slice(scope.pathname.length)))));
  // The page names the engine build this browser uses, so only that one is kept.
  if (e.data && e.data.engine) {
    e.waitUntil(
      Promise.all(e.data.engine.filter((p) => p in ENGINE).map(keep)).then(
        () => e.source?.postMessage({ offline: true }),
        (err) => e.source?.postMessage({ offline: false, why: String(err) }),
      ),
    );
  }
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const path = decodeURIComponent(url.pathname.slice(scope.pathname.length));
  if (path in ENGINE) return e.respondWith(engine(path));
  if (path.startsWith("api/")) return;

  const page = req.mode === "navigate";
  const saved = page ? PAGE(path.replace(/index\.html$/, "").replace(/\/$/, "")) : path;
  // Online, pages and their data always come from the network, so a new release shows at once.
  // Scripts, styles and fonts have their hash in the name and can come straight from the cache.
  if (page || path.endsWith(".txt")) return e.respondWith(fresh(req, saved, page));
  if (url.searchParams.has("_rsc")) return;
  if (HASH.has(path)) e.respondWith(fromShell(path).then((r) => r || fetch(req)));
});

async function fresh(req, saved, page) {
  const copy = async () => (await fromShell(saved)) || (page ? fromShell(PAGE("")) : undefined);
  if (!self.navigator.onLine) {
    const hit = await copy();
    if (hit) return hit;
  }
  // GitHub Pages lets browsers keep a page for ten minutes. Ask whether it is still current.
  const net = fetch(req.url, { cache: "no-cache", redirect: "manual", credentials: "same-origin" });
  net.catch(() => {});
  const slow = new Promise((r) => setTimeout(r, 4000));
  const first = await Promise.race([net.catch(() => null), slow]);
  if (first) return first;
  return (await copy()) || net.catch(() => Response.error());
}

const PAGE = (clean) => __PAGE__;
