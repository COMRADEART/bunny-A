#!/usr/bin/env node
/** UI polish before/after captures: the most-used screens in the default glass theme, light and dark, at three widths.
 *  Usage: node scripts/ui-polish-captures.mjs [base] [label]
 *    base   a running UI (npm run dev, or the preview at 127.0.0.1:8081), default http://127.0.0.1:8080
 *    label  a folder name for this run, e.g. "before" on main and "after" on the polish branch
 *  Output: docs/ux/ui-polish/<label>/<view>-<theme>-<width>.png plus verdict.json. Captures only; nothing is saved
 *  to the Host. With no Host online the screens show their offline state, which the verdict records. */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const base = process.argv[2] || "http://127.0.0.1:8080";
const label = (process.argv[3] || "capture").replace(/[^a-z0-9-]/gi, "-");
const outDir = resolve("docs/ux/ui-polish", label);
mkdirSync(outDir, { recursive: true });

const VIEWS = ["chat", "tasks", "approvals", "agents", "settings"];
const THEMES = ["light", "dark"];
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "768", width: 768, height: 1024 },
  { name: "390", width: 390, height: 844 },
];

const browser = await chromium.launch({ headless: true });
const verdict = { base, label, captured: [], errors: [] };
try {
  for (const size of WIDTHS)
    for (const theme of THEMES)
      for (const view of VIEWS) {
        const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
        const errors = [];
        page.on("pageerror", (err) => errors.push(String(err?.message || err)));
        try {
          await page.goto(new URL(`?uitheme=glass&theme=${theme}&view=${view}`, base).href, { waitUntil: "domcontentloaded", timeout: 30000 });
          await page.waitForSelector(`.bunny-app[data-theme="${theme}"]`, { timeout: 20000 });
          await page.waitForTimeout(1200);
          const path = resolve(outDir, `${view}-${theme}-${size.name}.png`);
          await page.screenshot({ path, fullPage: false });
          const host = await page.locator(".connection-dot[data-online='true']").count();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
          verdict.captured.push({ view, theme, width: size.width, path, hostOnline: host > 0, sidewaysScroll: overflow, pageErrors: errors });
        } catch (err) {
          verdict.errors.push({ view, theme, width: size.width, error: String(err?.message || err) });
        } finally {
          await page.close();
        }
      }
} finally {
  await browser.close();
}
writeFileSync(resolve(outDir, "verdict.json"), JSON.stringify(verdict, null, 2));
console.log(`${verdict.captured.length} captures, ${verdict.errors.length} errors -> ${outDir}`);
