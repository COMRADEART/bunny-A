import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const themeTsx = readFileSync(fileURLToPath(new URL("./theme.tsx", import.meta.url)), "utf8");
const css = readFileSync(fileURLToPath(new URL("./themes/glass-craft.css", import.meta.url)), "utf8");

test("glass-craft.css loads after themes.css in theme.tsx", () => {
  const themesIdx = themeTsx.indexOf('import "./themes/themes.css";');
  const craftIdx = themeTsx.indexOf('import "./themes/glass-craft.css";');
  assert.ok(themesIdx >= 0, "themes.css import exists");
  assert.ok(craftIdx > themesIdx, "glass-craft.css is imported after themes.css");
});

test("glass-craft.css never overrides --blur and stays scoped to the glass theme", () => {
  assert.doesNotMatch(css, /--blur\s*:/, "blur stays owned exclusively by the transparency preference");
  assert.doesNotMatch(css, /\[data-ui-theme="(?!glass)/, "never targets any non-glass theme id");
  assert.match(css, /\.bunny-app\.t8-app\[data-ui-theme="glass"\]\[data-material="glass"\]/);
});

test("glass-craft.css never puts position: relative on sticky or fixed shell regions", () => {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const relativeMatches = [...withoutComments.matchAll(/([^{}]+)\{[^}]*position:\s*relative[^}]*\}/g)];
  for (const match of relativeMatches) {
    const selector = match[1]!;
    assert.doesNotMatch(selector, /\.app-sidebar\b/, "app-sidebar stays sticky");
    assert.doesNotMatch(selector, /\.cx-panel\b/, "cx-panel stays sticky/fixed");
    assert.doesNotMatch(selector, /\.ws-drawer\b/, "ws-drawer stays fixed");
    assert.doesNotMatch(selector, /\.app-topbar\b/, "app-topbar stays sticky");
  }
});

test("glass-craft.css includes all accessibility and pointer fallbacks", () => {
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\)/);
  assert.match(css, /@media \(forced-colors: active\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(pointer: coarse\)/);
  assert.match(css, /mask-composite:\s*exclude/);
  assert.match(css, /-webkit-mask-composite:\s*xor/);
  assert.match(css, /\.glass-progressive-blur/);
});

test("glass-craft.css keeps the sticky Context panel below the sticky topbar", () => {
  assert.match(css, /\.workspace-split > \.cx-panel:not\(\.ws-drawer\)\s*\{[^}]*top:\s*calc\(58px \+ var\(--s4\)\)/);
});

test("glass-craft.css fixes undefined command-palette custom properties for glass", () => {
  assert.doesNotMatch(css, /var\(--line\b/);
  assert.doesNotMatch(css, /var\(--surface-hover\b/);
  assert.match(css, /\.command-palette \[cmdk-input\]/);
  assert.match(css, /\.command-palette \[cmdk-item\]\[data-selected="true"\]/);
});

test("glass-craft.css includes atmospheric backdrop, container markers, and glass press wave", () => {
  assert.match(css, /\.glass-atmosphere-canvas/);
  assert.match(css, /@keyframes gc-press-wave/);
  assert.match(css, /\[data-gp-held="true"\]/);
  assert.match(css, /\[data-gp-wave="true"\]::before/);
});
