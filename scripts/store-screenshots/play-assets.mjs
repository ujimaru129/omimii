/* global process, Buffer */
// Google Play listing graphics: app icon 512x512 (PNG, from the B-1 ink icon) and the feature graphic
// 1024x500 (wordmark + tagline on paper; the tagline never breaks). Brand art only, no photos.
// Usage: node scripts/store-screenshots/play-assets.mjs [out dir=docs/store/screenshots/play]
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = resolve(process.argv[2] ?? "docs/store/screenshots/play");
mkdirSync(out, { recursive: true });
const svg = (name) => readFileSync(`${root}/docs/brand/${name}`, "utf8");
const font = Buffer.from(readFileSync(`${root}/apps/mobile/assets/fonts/NotoSansJP-400.ttf`)).toString("base64");

const b = await chromium.launch();
const p = await b.newPage();
await p.setViewportSize({ width: 512, height: 512 });
await p.setContent(`<style>*{margin:0}svg{display:block;width:512px;height:512px}</style>${svg("memimi-icon-ink.svg")}`);
await p.screenshot({ path: `${out}/icon-512.png` });

await p.setViewportSize({ width: 1024, height: 500 });
await p.setContent(`<style>@font-face{font-family:JP;src:url(data:font/ttf;base64,${font})}*{margin:0}
body{width:1024px;height:500px;background:#F6F4EF;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:34px}
.w svg{width:400px;height:auto;display:block}.t{font:400 34px JP;color:#1F1D24;white-space:nowrap;letter-spacing:.08em}</style>
<div class="w">${svg("memimi-wordmark-ink.svg")}</div><div class="t">見るたび、聴くたび、好きになる。</div>`);
await p.waitForTimeout(300);
await p.screenshot({ path: `${out}/feature-1024x500.png` });
await b.close();
