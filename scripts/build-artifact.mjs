// Builds the static demo (artifact/dist): one HTML page + app.js + app.css.
// Usage: node scripts/build-artifact.mjs
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "artifact", "dist");
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, "artifact", "main.tsx")],
  outfile: join(out, "app.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  minify: true,
  legalComments: "none",
  jsx: "automatic",
  tsconfig: join(root, "tsconfig.json"),
  alias: {
    "next/link": join(root, "artifact", "shims", "next-link.tsx"),
    "next/dynamic": join(root, "artifact", "shims", "next-dynamic.tsx"),
  },
  define: { "process.env": JSON.stringify({ NODE_ENV: "production" }) },
  logLevel: "warning",
});

// The artifact host doesn't serve /public — inline the logo as a data URI.
const icon = "data:image/svg+xml;base64," + readFileSync(join(root, "public", "icon.svg")).toString("base64");
const jsPath = join(out, "app.js");
writeFileSync(jsPath, readFileSync(jsPath, "utf8").replaceAll('"/icon.svg"', JSON.stringify(icon)));

execFileSync(
  process.execPath,
  [join(root, "node_modules", "tailwindcss", "lib", "cli.js"), "-c", join(root, "artifact", "tailwind.config.ts"), "-i", join(root, "app", "globals.css"), "-o", join(out, "app.css"), "--minify"],
  { cwd: root, stdio: "inherit" },
);

writeFileSync(
  join(out, "index.html"),
  `<title>BheedMeter</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700;800&display=swap">
<link rel="stylesheet" href="app.css">
<style>
  /* Single, deliberately light look (the product's own design); colours are set explicitly. */
  :root { --font-sans: "Inter Tight", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color-scheme: light; }
  body { background: #f4f4f4; color: #121212; font-family: var(--font-sans); }
  #boot { display: grid; place-items: center; min-height: 60vh; color: #71717a; font: 500 14px var(--font-sans); }
</style>
<div id="root" class="min-h-screen font-sans"><div id="boot">Loading BheedMeter…</div></div>
<script src="app.js"></script>
`,
);

for (const f of ["index.html", "app.js", "app.css"]) console.log(f.padEnd(12), (statSync(join(out, f)).size / 1024).toFixed(0), "kB");
