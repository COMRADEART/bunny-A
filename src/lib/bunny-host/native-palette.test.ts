/**
 * One look everywhere: the glass theme in ui-theme.ts is the only source of Bunny's colours. The Mac, iPhone, Windows
 * and Android apps cannot import it, so each keeps a copy, and this test holds every copy to the source.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolveTheme, DEFAULT_UI_PREFERENCE } from "./ui-theme.ts";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const dark = resolveTheme({ ...DEFAULT_UI_PREFERENCE, theme: "glass", variant: "dark" }).palette;
const light = resolveTheme({ ...DEFAULT_UI_PREFERENCE, theme: "glass", variant: "light" }).palette;

/** "#0b0d12" or "rgba(10, 13, 22, 0.6)" as "0B0D12": native copies are opaque, so only the colour itself is compared. */
function hex(css: string): string {
  if (css.startsWith("#")) return css.slice(1).toUpperCase();
  return css.match(/\d+/g)!.slice(0, 3).map((part) => Number(part).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** What a native app calls each shared colour. */
const DARK: Record<string, string> = {
  bg: dark.page, sidebar: dark.panelSolid, elevated: dark.elevated, field: dark.field, text: dark.fg, muted: dark.muted, subtle: dark.muted,
  action: dark.action, actionInk: dark.actionInk, glow: dark.focus, positive: dark.positive, negative: dark.negative, warning: dark.warning,
};

function swift(source: string, name: string): string | undefined {
  const line = source.match(new RegExp(`static let ${name} = Color\\((.*)`))?.[1] ?? "";
  const written = line.match(/hex: "#([0-9A-Fa-f]{6})"/)?.[1];
  if (written) return written.toUpperCase();
  const parts = [...line.matchAll(/(\d+)\/255/g)].map((match) => Number(match[1]));
  return parts.length === 3 ? parts.map((part) => part.toString(16).padStart(2, "0")).join("").toUpperCase() : undefined;
}

test("the Mac app wears the shared colours", () => {
  const source = read("native/macos/BunnyA/Models.swift").split("enum BunnyPalette {")[1]!.split("\n}")[0]!;
  for (const [name, colour] of Object.entries(DARK)) assert.equal(swift(source, name), hex(colour), `BunnyPalette.${name}`);
});

test("the Mac app has no violet greys of its own beside the shared colours", () => {
  const strays: string[] = [];
  for (const file of readdirSync(new URL("../../../native/macos/BunnyA/", import.meta.url)).filter((name) => name.endsWith(".swift")))
    read(`native/macos/BunnyA/${file}`).split("\n").forEach((line, index) => {
      for (const [, red, green, blue] of line.matchAll(/red: (\d+)\/255(?:\.0)?, green: (\d+)\/255(?:\.0)?, blue: (\d+)\/255/g))
        if (red === green && Number(blue) > Number(red)) strays.push(`${file}:${index + 1}`);
    });
  assert.deepEqual(strays, []);
});

test("the iPhone app wears the shared colours, on the pairing screen too", () => {
  const source = read("ios/Sources/BunnyACompanionApp/CompanionTabsView.swift").split("enum CompanionPalette {")[1]!.split("\n}")[0]!;
  for (const [name, colour] of Object.entries(DARK)) if (name !== "sidebar" && name !== "elevated") assert.equal(swift(source, name), hex(colour), `CompanionPalette.${name}`);
  assert.doesNotMatch(read("ios/Sources/BunnyACompanionApp/PairingView.swift"), /Color\(red:/, "the pairing screen uses CompanionPalette");
});

test("the Windows app wears the shared colours, and its notch starts from them", () => {
  const app = read("native/windows/BunnyA/App.xaml");
  const brush = (source: string, key: string) => source.match(new RegExp(`x:Key="${key}" Color="#([0-9A-Fa-f]{6})"`))?.[1]?.toUpperCase();
  const names = { BackgroundBrush: "bg", FieldBrush: "field", TextBrush: "text", MutedBrush: "muted", SubtleBrush: "subtle", ActionBrush: "action", ActionTextBrush: "actionInk", PositiveBrush: "positive", NegativeBrush: "negative", WarningBrush: "warning", GlowBrush: "glow" };
  for (const [key, name] of Object.entries(names)) assert.equal(brush(app, key), hex(DARK[name]!), key);
  const notch = read("native/windows/BunnyA/NotchWindow.xaml");
  for (const [key, name] of Object.entries({ NotchAccent: "action", NotchPositive: "positive", NotchNegative: "negative" })) assert.equal(brush(notch, key), hex(DARK[name]!), key);
});

test("the Android app wears the shared colours in both its appearances", () => {
  const source = read("android/app/src/main/java/com/routeragent/jev/CompanionAppearance.java");
  for (const [look, palette] of [["SILVER", light], ["GRAPHITE", dark]] as const) {
    const values = source.match(new RegExp(`Palette ${look} = new Palette\\(([^;]+)\\);`))![1]!.match(/0x[0-9A-F]{8}/g)!.map((value) => value.slice(4));
    const wanted = [palette.page, palette.panel, palette.panelSolid, palette.elevated, palette.fg, palette.muted, palette.action, palette.actionInk, palette.positive, palette.negative, palette.warning];
    assert.deepEqual(values.slice(0, wanted.length), wanted.map(hex), look);
  }
});
