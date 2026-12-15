// Builds the standalone Safari / GitHub Pages version: one
// self-contained index.html (repo root + docs/) from the same client
// and server-action source as the Muse build. SDK pieces are swapped
// for the shims in standalone/shims/; a few UI strings are rewritten so
// Sources/Privacy stay honest for this build (satellite available via
// Esri, dispatch parsed on-phone, road news from official feeds only,
// data in this browser's localStorage). Every rewrite must match, or
// the build fails loudly instead of shipping stale claims.
//
//   bun install && bun run build:pages
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shim = (name) => join(root, "standalone", "shims", name);

const REPLACEMENTS = {
  "client/src/App.tsx": [
    [
      `import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };`,
      `import { actionFields } from "@hatch/space-sdk/fields";`,
    ],
    // Layers menu: real Satellite option (Esri) in this build.
    [
      `{ value: "grayscale", label: "Grayscale", note: "Route stands out" },`,
      `{ value: "grayscale", label: "Grayscale", note: "Route stands out" },\n    { value: "satellite", label: "Satellite", note: "" },`,
    ],
    [
      `aria-label="Map view: Regular, Light, Dark, or Grayscale"`,
      `aria-label="Map view: Regular, Light, Dark, Grayscale, or Satellite"`,
    ],
    // Remove the disabled "Satellite unavailable" row.
    [
      /<div\n\s+aria-disabled="true"[\s\S]*?Unavailable in Muse map\n\s+<\/span>\n\s+<\/span>\n\s+<\/div>/,
      ``,
    ],
    [
      `baseStyle={mapStyle === "grayscale" ? "grayscale" : light ? "light" : "dark"}`,
      `baseStyle={mapStyle === "satellite" ? "satellite" : mapStyle === "grayscale" ? "grayscale" : light ? "light" : "dark"}`,
    ],
    // Top to bottom on iPhone: exact viewport, no bottom gap.
    [
      `"calc(100dvh - var(--header-height, 0px) - max(var(--bottom-padding, 0px), var(--twsa-safe-area-inset-bottom, 0px)))"`,
      `"100dvh"`,
    ],
    // Sheet fills top to bottom (small map peek under the notch).
    [`const sheetH = panelOpen ? "82dvh" : "0px";`,
     `const sheetH = panelOpen ? "calc(100dvh - env(safe-area-inset-top, 0px) - 8px)" : "0px";`],
    [`h-[82dvh]`, `h-[calc(100dvh-env(safe-area-inset-top,0px)-8px)] md:h-auto`],
    [`<span className="block text-[13px] text-[var(--dim)]">{opt.note}</span>`, ``],
    // Plain labels, only needed words.
    [`{ value: "auto", label: "Regular", note: "Follows phone" },`,
     `{ value: "auto", label: "Map", note: "" },`],
    [`{ value: "light", label: "Light", note: "Regular, bright" },`,
     `{ value: "light", label: "Light", note: "" },`],
    [`{ value: "dark", label: "Dark", note: "Regular, night" },`,
     `{ value: "dark", label: "Dark", note: "" },`],
    [`{ value: "grayscale", label: "Grayscale", note: "Route stands out" },`,
     `{ value: "grayscale", label: "Clean", note: "" },`],
    // Settings map segmented control gains Satellite.
    [
      `{([\"auto\", \"light\", \"dark\", \"grayscale\"] as const).map((m) => (`,
      `{([\"auto\", \"light\", \"dark\", \"grayscale\", \"satellite\"] as const).map((m) => (`,
    ],
    [
      `{m === \"auto\" ? \"Regular\" : m === \"grayscale\" ? \"Gray\" : m}`,
      `{m === \"auto\" ? \"Regular\" : m === \"grayscale\" ? \"Clean\" : m === \"satellite\" ? \"Sat\" : m}`,
    ],
    [
      `Views switch in the app (layers button). Satellite imagery isn't available in the Muse map.`,
      `Views switch in the app (layers button). Highways and state/city names show in every view except Clean. Satellite is Esri World Imagery.`,
    ],
    // Sources: news is official feeds only here (no web-search API).
    [`count: "3+ live families"`, `count: "official feeds"`],
    [
      `["Web publishers", "", "3 search angles, corroborated"],`,
      `["Web publishers", "", "Not in Safari build — official feeds only"],`,
    ],
    // Sources: map views incl. satellite.
    [
      `["Regular / Light / Dark / Grayscale", "", "Switch in the app, layers button"],`,
      `["Regular / Light / Dark / Clean / Satellite", "", "Highways + state/city names; Clean has no names"],`,
    ],
    [
      `["Satellite", "", "Unavailable in the Muse map"],`,
      `["Satellite (Esri)", "https://www.esri.com", "World Imagery tiles"],\n      ["Basemap (OSM / Esri)", "https://www.openstreetmap.org/copyright", "Keyless; Esri highways + state/city labels"],`,
    ],
    [
      `limit: "Map views toggle inside Preplan. Satellite imagery is not available in the Muse map, so there is no satellite handoff. Reviews/ratings are not pulled into the app.",`,
      `limit: "Map views toggle inside Preplan (Leaflet; keyless OSM/Esri basemap and satellite, no API key). Reviews/ratings are not pulled into the app.",`,
    ],
    // Privacy: on-phone parser, no app server, satellite available.
    [
      `fuel sources above; the dispatch text you paste and news\n              search results go to the AI decode/summary step. Auto-refresh`,
      `fuel sources above; the dispatch text you paste is parsed on\n              this phone and is not sent out. Auto-refresh`,
    ],
    [
      `the blue dot. It is not sent to the app server and not stored.`,
      `the blue dot. There is no app server in this build; it is not sent anywhere or stored.`,
    ],
    [
      `Grayscale) switch inside the app; satellite imagery is not\n              available in the Muse map.`,
      `Grayscale/Satellite) switch inside the app.`,
    ],
    [
      `<strong>Stored in this app:</strong> loads you save (including`,
      `<strong>Stored in this browser (localStorage):</strong> loads you save (including`,
    ],
  ],
  "server/src/actions.ts": [
    [
      `mapStyle: z.enum(["auto", "light", "dark", "grayscale"]),`,
      `mapStyle: z.enum(["auto", "light", "dark", "grayscale", "satellite"]),`,
    ],
    // Long truck routes with alternates can take >30s on the public
    // Valhalla service from a phone; give the standalone build longer.
    [`signal: AbortSignal.timeout(30000),`, `signal: AbortSignal.timeout(90000),`],
  ],
};

const plugin = {
  name: "preplan-standalone",
  setup(build) {
    const aliases = new Map([
      ["@hatch/space-sdk", shim("sdk.ts")],
      ["@hatch/space-sdk/client", shim("client.ts")],
      ["@hatch/space-sdk/map", shim("map.tsx")],
      ["@hatch/space-sdk/fields", shim("fields.ts")],
      ["drizzle-orm", shim("drizzle.ts")],
      ["drizzle-orm/batch", shim("drizzle.ts")],
    ]);
    build.onResolve({ filter: /.*/ }, (args) => {
      if (aliases.has(args.path)) return { path: aliases.get(args.path) };
      if (args.path.endsWith("server/src/schema") || args.path === "./schema") {
        return { path: shim("schema.ts") };
      }
      return null;
    });
    build.onLoad({ filter: /(App\.tsx|actions\.ts)$/ }, async (args) => {
      const rel = args.path.endsWith("App.tsx")
        ? "client/src/App.tsx"
        : "server/src/actions.ts";
      let contents = await readFile(args.path, "utf8");
      for (const [find, replace] of REPLACEMENTS[rel]) {
        const before = contents;
        contents =
          find instanceof RegExp
            ? contents.replace(find, replace)
            : contents.replace(find, replace);
        if (contents === before) {
          throw new Error(`Standalone rewrite did not match in ${rel}: ${String(find).slice(0, 90)}`);
        }
      }
      return { contents, loader: rel.endsWith(".tsx") ? "tsx" : "ts" };
    });
  },
};

const result = await Bun.build({
  entrypoints: [join(root, "standalone", "main.tsx")],
  target: "browser",
  format: "iife",
  minify: true,
  plugins: [plugin],
  define: { "process.env.NODE_ENV": '"production"' },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}
const js = await result.outputs[0].text();

// Tailwind v4 CLI compiles theme.css (scans client + shims via @source).
const cssProc = Bun.spawn(
  [join(root, "node_modules", ".bin", "tailwindcss"), "-i", join(root, "standalone", "theme.css"), "--minify"],
  { cwd: root, stdout: "pipe", stderr: "inherit" },
);
const css = await new Response(cssProc.stdout).text();
if ((await cssProc.exited) !== 0 || css.length < 1000) {
  console.error("Tailwind build failed");
  process.exit(1);
}

const logo = await readFile(join(root, "assets", "preplan-logo.svg"), "utf8");
const hash = createHash("sha256").update(js + css).digest("hex").slice(0, 12);

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="color-scheme" content="light dark" />
<title>Preplan</title>
<meta name="description" content="Truck route, weather, hours, parking, pay. USA, Canada, Mexico." />
<meta name="theme-color" content="#000000" />
<link rel="preconnect" href="https://tile.openstreetmap.org" />
<link rel="preconnect" href="https://server.arcgisonline.com" />
<style>html{touch-action:manipulation;-webkit-text-size-adjust:100%}</style>
<meta name="mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-capable" content="yes" />
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="apple-mobile-web-app-title" content="Preplan" />
<link rel="icon" href="preplan-logo.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="preplan-logo.svg" />
<link rel="manifest" href="manifest.webmanifest" />
<style>${css}</style>
</head>
<body>
<div data-generated-space-root=""></div>
<script>${js.replace(/<\/script>/g, "<\\/script>")}</script>
</body>
</html>
`;

const manifest = JSON.stringify(
  {
    name: "Preplan",
    short_name: "Preplan",
    description: "Truck route, weather, hours, parking, pay. USA, Canada, Mexico.",
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#000000",
    theme_color: "#000000",
    icons: [{ src: "preplan-logo.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  },
  null,
  2,
) + "\n";

const sw = `// Preplan offline shell. Network-first for same-origin GETs; cache is offline fallback; bumped by
// build hash ${hash}. Map tiles and live data still need signal.
const CACHE = "preplan-${hash}";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "./index.html", "./preplan-logo.svg", "./manifest.webmanifest"])).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
`;

for (const dir of [root, join(root, "docs")]) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "index.html"), html);
  await writeFile(join(dir, "manifest.webmanifest"), manifest);
  await writeFile(join(dir, "sw.js"), sw);
  await writeFile(join(dir, "preplan-logo.svg"), logo);
}
console.log(`Built index.html (${(html.length / 1024).toFixed(0)} KiB, hash ${hash}) at repo root and docs/`);
