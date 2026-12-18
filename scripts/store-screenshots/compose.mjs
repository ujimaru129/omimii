/* global process, Buffer */
// Store screenshots, step 2: caption + framed screen. iOS 6.9" 1320x2868 and Android phone 1080x1920 (JPEG).
// Usage: node scripts/store-screenshots/compose.mjs <work dir> [out dir=docs/store/screenshots]
// One weight (400), Noto Sans JP + Jost, paper / ink / brand red: the app's own type and colours.
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const FONTS = resolve(here, "../../apps/mobile/assets/fonts");
const work = resolve(process.argv[2] ?? ".");
const out = resolve(process.argv[3] ?? "docs/store/screenshots");
const b64 = (p) => Buffer.from(readFileSync(p)).toString("base64");
const fonts = `@font-face{font-family:JP;src:url(data:font/ttf;base64,${b64(`${FONTS}/NotoSansJP-400.ttf`)})}@font-face{font-family:EN;src:url(data:font/ttf;base64,${b64(`${FONTS}/Jost-400.ttf`)})}`;

// [raw screen, small English label, caption] — the order and captions of submission.md §6.
const SHOTS = [
  ["1-home", "VOICE & PHOTO", "推しの声を、耳元に。"],
  ["2-product", "PREVIEW", "試聴してから、1 作品ずつ"],
  ["3-player", "NOW PLAYING", "画面を消しても、眠るまで"],
  ["4c-timer", "SLEEP TIMER", "決めた時間に、静かに止まる"],
  ["5-downloads", "OFFLINE", "電波がなくても聴ける"],
  ["6-library", "LIBRARY", "買った作品は、ずっと手元に"],
];
const SIZES = {
  "ios-6.9": { w: 1320, h: 2868, cap: 300, en: 34, jp: 84, top: 560, sw: 1040 },
  "android-phone": { w: 1080, h: 1920, cap: 150, en: 24, jp: 60, top: 330, sw: 800 },
};

const b = await chromium.launch();
const p = await b.newPage();
for (const [dev, z] of Object.entries(SIZES)) {
  const dir = `${out}/${dev}`;
  mkdirSync(dir, { recursive: true });
  await p.setViewportSize({ width: z.w, height: z.h });
  for (const [i, [name, en, jp]] of SHOTS.entries()) {
    const sh = Math.round((z.sw * 2532) / 1170);
    await p.setContent(`<style>${fonts}*{margin:0}body{width:${z.w}px;height:${z.h}px;background:#F6F4EF;overflow:hidden;position:relative}
.en{position:absolute;top:${z.cap - z.en * 2.2}px;width:100%;text-align:center;font:400 ${z.en}px EN;letter-spacing:.32em;color:#B8322F}
.jp{position:absolute;top:${z.cap}px;width:100%;text-align:center;font:400 ${z.jp}px/1.3 JP;color:#1F1D24;white-space:nowrap}
.ph{position:absolute;left:${(z.w - z.sw) / 2}px;top:${z.top}px;width:${z.sw}px;height:${sh}px;border-radius:${z.sw * 0.09}px;overflow:hidden;box-shadow:0 30px 80px rgba(31,29,36,.18);border:${Math.round(z.sw * 0.012)}px solid #1F1D24}
.ph img{width:100%;height:100%;display:block}</style>
<div class="en">${en}</div><div class="jp">${jp}</div><div class="ph"><img src="data:image/png;base64,${b64(`${work}/raw/${name}.png`)}"></div>`);
    await p.waitForTimeout(300);
    await p.screenshot({ path: `${dir}/0${i + 1}.jpg`, type: "jpeg", quality: 90 });
  }
}
await b.close();
