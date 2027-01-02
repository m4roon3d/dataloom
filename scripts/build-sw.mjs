// Writes the service worker for the build that just finished.
//   node scripts/build-sw.mjs out   static export (GitHub Pages)
//   node scripts/build-sw.mjs       server build; the worker goes to public/
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";

const dir = process.argv[2];
const hash = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 12);
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)])) : []);
const files = new Map();
const engine = {};
const add = (root, prefix = "") => {
  for (const f of walk(root)) {
    const path = posix.join(prefix, relative(root, f).split(sep).join("/"));
    if (/(^|\/)(sw\.js|404\.html|\.nojekyll)$|\.map$/.test(path)) continue;
    if (path.startsWith("duckdb/")) engine[path] = hash(readFileSync(f));
    else files.set(path, hash(readFileSync(f)));
  }
};

let page;
if (dir) {
  add(dir);
  page = "clean ? `${clean}/index.html` : 'index.html'";
} else {
  add(".next/static", "_next/static");
  add("public");
  const build = readFileSync(".next/BUILD_ID", "utf8").trim();
  const routes = Object.keys(JSON.parse(readFileSync(".next/prerender-manifest.json", "utf8")).routes).filter((r) => !/^\/_|\./.test(r));
  for (const r of routes) files.set(r.slice(1), hash(build + r));
  page = "clean";
}
if (!Object.keys(engine).length) throw new Error("No DuckDB files found. Run scripts/copy-duckdb.mjs first.");

const list = [...files].sort(([a], [b]) => (a < b ? -1 : 1));
const src = readFileSync("scripts/sw.js", "utf8");
const version = hash(src + JSON.stringify(list) + JSON.stringify(engine));
const fill = { __VERSION__: version, __FILES__: JSON.stringify(list), __ENGINE__: JSON.stringify(engine), __PAGE__: page };
writeFileSync(join(dir ?? "public", "sw.js"), src.replace(/__(VERSION|FILES|ENGINE|PAGE)__/g, (m) => fill[m]));
console.log(`Service worker ${version}: ${list.length} files, engine kept separately`);
