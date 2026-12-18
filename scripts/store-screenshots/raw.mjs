/* global process, console, document, window */
// Store screenshots, step 1: screens from the preview build (docs/store/submission.md §6).
// Needs the preview running: `node scripts/dev/serve-media.mjs jobs/transcode/out 8090` and, in apps/mobile,
//   EXPO_PUBLIC_PREVIEW=1 EXPO_PUBLIC_PREVIEW_MEDIA_URL=http://127.0.0.1:8090 npx expo start --web --port 8099
// Usage: node scripts/store-screenshots/raw.mjs <work dir>   (writes <work dir>/raw/*.png, 390x844 at 3x)
// The preview banner is hidden for the shot only. Replace the test works with real ones before submitting.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pid } from "./ids.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const OUT = resolve(process.argv[2] ?? ".", "raw");
const BASE = process.env.PREVIEW_URL ?? "http://127.0.0.1:8099";
mkdirSync(OUT, { recursive: true });

const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });
const errs = [];
p.on("pageerror", (e) => errs.push(`PAGEERROR ${e.message.slice(0, 300)}`));
const nav = async (path, wait = 2500) => {
  await p.evaluate((x) => window.__previewRouter.push(x), path);
  await p.waitForTimeout(wait);
};
const hideBanner = () =>
  p.evaluate(() => {
    for (const el of document.querySelectorAll("div")) {
      if (el.childElementCount === 0 && el.textContent === "プレビューモード（サンプルデータ・決済なし）") el.parentElement.style.display = "none";
    }
  });
const shot = async (name) => {
  await hideBanner();
  await p.waitForTimeout(400);
  await p.screenshot({ path: `${OUT}/${name}.png` });
};
const wheel = async (dy) => {
  await p.mouse.move(195, 450);
  await p.mouse.wheel(0, dy);
  await p.waitForTimeout(800);
};

await p.goto(`${BASE}/`, { waitUntil: "networkidle", timeout: 300000 });
await p.waitForTimeout(3500);
await nav("/login");
await p.getByLabel("メールアドレス").fill("preview@example.com");
await p.getByText("コードを送信").click();
await p.waitForTimeout(1500);
await p.getByLabel("確認コード").fill("123456");
await p.getByText("ログイン", { exact: true }).last().click();
await p.waitForTimeout(2500);

await nav("/");
await shot("1-home");
for (const k of ["story-5", "story-4", "story-3", "story-2"]) {
  await nav(`/product/${pid(`product-${k}`)}`);
  if (await p.getByText("購入へ進む").count()) {
    await shot("2-product");
    break;
  }
}
await nav(`/product/${pid("product-story-1")}`);
await p.mouse.click(195, 815); // 再生する
await p.waitForTimeout(4000);
await shot("3-player");
await nav(`/product/${pid("product-sleep-5")}`);
await p.mouse.click(195, 815);
await p.waitForTimeout(3500);
await wheel(330);
await p.mouse.click(282, 451); // スリープタイマー
await p.waitForTimeout(1500);
await p.getByText("30分", { exact: true }).first().click({ force: true });
await p.waitForTimeout(2500);
await shot("4c-timer");
await nav("/library", 3000);
const dl = p.getByRole("button", { name: /をダウンロード$/ });
for (let i = 0; i < 3; i++) {
  await dl.first().click({ force: true }).catch((e) => errs.push(`download ${e.message.slice(0, 80)}`));
  await p.waitForTimeout(600);
}
await p.waitForTimeout(6000);
await shot("6-library");
await nav("/downloads", 3000);
await shot("5-downloads");
console.info(errs.join("\n") || "no errors");
await b.close();
