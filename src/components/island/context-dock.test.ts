import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PHONE_PROFILE_QUERY } from "./workspace-layout.ts";

/**
 * E5D dock fixes: the phone-profile bands in glass.css (the dock's expanded content) and premium.css (the offline
 * toast) must stay word-for-word in lockstep with workspace-layout.ts's probe, so the shell and the dock always
 * choose the same profile; each band keeps the exact rule shape the captures need.
 */
const glass = readFileSync(fileURLToPath(new URL("./glass.css", import.meta.url)), "utf8");
const premium = readFileSync(fileURLToPath(new URL("./premium.css", import.meta.url)), "utf8");
const contextPanel = readFileSync(fileURLToPath(new URL("./context-panel.tsx", import.meta.url)), "utf8");
const premiumPanel = readFileSync(fileURLToPath(new URL("./premium.tsx", import.meta.url)), "utf8");

const band = (css: string) =>
  /@media \(max-width: 767px\), \(max-height: 500px\) and \(min-width: 768px\) \{[\s\S]*?\n\}/.exec(css);

test("E5D dock: the phone band query is the model's own profile in both stylesheets", () => {
  assert.ok(glass.includes(`@media ${PHONE_PROFILE_QUERY}`), "the glass.css dock band matches the probe");
  assert.ok(premium.includes(`@media ${PHONE_PROFILE_QUERY}`), "the premium.css toast band matches the probe");
});

test("E5D dock: the expanded dock joins the split's flow on the phone band, never the fixed drawer", () => {
  const block = band(glass);
  assert.ok(block, "the glass.css phone band exists");
  assert.ok(
    block[0].includes('.cx-panel[data-collapsed="false"]:not(.ws-drawer)'),
    "the rule keys the expanded in-flow panel and leaves the narrow-desktop drawer alone",
  );
  assert.ok(block[0].includes("position: static"), "no fixed overlay over the workspace");
  assert.ok(block[0].includes("grid-column: 1 / -1"), "the dock takes its own full-width row");
  assert.ok(block[0].includes("max-height: none"), "the flow section is not height-clamped");
});

test("Desktop shell notice: an in-flow banner inside the workspace, never a layer over controls or the dock", () => {
  const block = band(premium);
  assert.ok(block, "the premium.css phone band exists");
  assert.ok(!block[0].includes(".bunny-toast"), "the phone band no longer positions the notice: it is in flow at every width");
  const rule = /\.t8-app:not\(\[data-surface="companion"\]\) \.bunny-toast \{[\s\S]*?\n\}/.exec(premium);
  assert.ok(rule, "the desktop-shell notice rule exists");
  assert.ok(rule[0].includes("position: sticky"), "the notice takes its own space and sticks to the top while scrolling");
  assert.ok(rule[0].includes("bottom: auto"), "no bottom anchoring that could sit over the page's last row");
  const split = premiumPanel.slice(premiumPanel.indexOf('className="workspace-split"'));
  assert.ok(
    /<main id="bunny-content" className="workspace-content"[^>]*>[\s\S]*?<Notice \/>/.test(split.slice(0, 600)),
    "the desktop shell renders the notice inside the workspace, first in the page",
  );
  const companion = premiumPanel.slice(premiumPanel.indexOf('data-surface="companion"'), premiumPanel.indexOf('className="workspace-split"'));
  assert.ok(companion.includes("<Notice />"), "the companion surface keeps its own toast above its dock");
});

test("E6A dock: the expanded phone dock joins the drawer's Escape contract and focus return", () => {
  assert.ok(
    premiumPanel.includes('placements.context === "dock" ? "dock"'),
    "premium hands the phone dock's placement to the panel instead of the desktop inline placement",
  );
  assert.ok(
    contextPanel.includes('placement !== "drawer" && placement !== "dock"'),
    "Escape binds for the expanded dock exactly as for the drawer",
  );
  assert.ok(contextPanel.includes('if (collapsed) return;'), "a collapsed dock has no Escape binding — the rail is not an overlay");
  assert.ok(
    contextPanel.includes('placement === "drawer" ? "cx-panel ws-drawer" : "cx-panel"'),
    "the dock keeps the in-flow class shape the glass.css phone band keys on",
  );
});