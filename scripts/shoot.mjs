// Dev-only QA: open the app, create a board, and capture viewport-height
// frames at desktop and phone widths, plus a few interaction states.
// Usage: node scripts/shoot.mjs <baseUrl> <outDir>
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";

const [base = "http://localhost:8920", out = "shots/raw"] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome" });
const errors = [];

async function frames(page, tag, max = 6) {
  const { sh, vh } = await page.evaluate(() => ({ sh: document.documentElement.scrollHeight, vh: innerHeight }));
  const n = Math.min(max, Math.ceil(sh / vh));
  for (let i = 0; i < n; i++) {
    await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), i * vh);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${out}/${tag}-${i}.png` });
  }
  const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  console.log(tag, `frames=${n}`, `scrollWidth=${o.sw}`, `clientWidth=${o.cw}`, o.sw > o.cw ? "OVERFLOW" : "ok");
}

for (const [w, h, tag] of [[1440, 900, "desk"], [390, 844, "mob"]]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: tag === "mob" ? 2 : 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${tag} console: ${m.text()}`));

  await page.goto(base + "/", { waitUntil: "networkidle" });
  await frames(page, `${tag}-intro`, 3);

  await page.click("#intro [data-open-board]");
  await page.waitForURL(/\/b\//);
  await page.waitForSelector(".a-item");
  await page.waitForTimeout(500);
  console.log(tag, "board", page.url().replace(base, ""));
  await frames(page, `${tag}-board`);

  // The guided moment: check the note, mark A-7 broken, look at the dry run.
  await page.click("#callout-go");
  await page.waitForTimeout(600);
  await page.click('.seg-b[data-status="broken"]');
  await page.waitForSelector("#ds-hits li");
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${tag}-dryrun.png` });
  console.log(tag, "dry run hits", await page.locator("#ds-hits li").count(), "|", await page.textContent("#ds-commit"));
  await page.fill("#ds-actor", "Mara");
  await page.click("#ds-commit");
  await page.waitForFunction(() => document.querySelector("#t-review")?.textContent === "8");
  await page.waitForTimeout(600);
  await page.evaluate(() => document.querySelector("#map").scrollIntoView({ block: "start", behavior: "instant" }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${tag}-after.png` });
  await page.evaluate(() => document.querySelector("#decisions").scrollIntoView({ block: "start", behavior: "instant" }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${tag}-review.png` });

  // Reaffirm one decision.
  await page.locator(".d-card.is-review .btn-primary").first().click();
  await page.fill("#dr-note", "Phones are up, but desk staff still take most bookings at peak hours.");
  await page.click("#dr-commit");
  await page.waitForFunction(() => document.querySelector("#t-review")?.textContent === "7");
  await page.evaluate(() => document.querySelector("#ledger").scrollIntoView({ block: "start", behavior: "instant" }));
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${tag}-ledger.png` });
  console.log(tag, "after reaffirm review =", await page.textContent("#t-review"));
  await ctx.close();
}
await browser.close();
console.log(errors.length ? errors.join("\n") : "no page errors");
