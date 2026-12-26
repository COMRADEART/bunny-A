/**
 * One shape for every page: the title is the page's name in the menu, the header comes from one component, Home alone
 * carries the widget board, and a phone gets the whole width.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { NAV_ADVANCED, NAV_PRIMARY } from "./nav-model.ts";
import { PHONE_PROFILE_QUERY } from "./workspace-layout.ts";

const here = new URL("./", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, here), "utf8");
const pages = readdirSync(here).filter((name) => name.endsWith(".tsx")).map((name) => [name, read(name)] as const);

test("every page is titled with its name in the menu", () => {
  const all = pages.map(([, source]) => source).join("\n");
  const untitled = [...NAV_PRIMARY, ...NAV_ADVANCED].filter((item) => item.view !== "chat")
    .filter(({ label }) => !new RegExp(`(<PageHeading\\s+title=(\\{[^}]*)?|heading=\\{\\{ title: |heading = \\{ title: )"${label}"`).test(all));
  assert.deepEqual(untitled.map((item) => item.label), []);
});

test("no page builds a header of its own, except an open Agent's workspace", () => {
  assert.deepEqual(pages.filter(([, source]) => source.includes('className="page-heading"')).map(([name]) => name), ["agentic.tsx", "ui.tsx"]);
  assert.equal(read("agentic.tsx").split('className="page-heading"').length, 2);
});

test("the widget board is part of Home, not a tail under every page", () => {
  assert.match(read("premium.tsx"), /widgetLayout === "board" && active === "chat" &&/);
});

test("on a phone the closed Context panel takes no column from the page", () => {
  const band = read("glass.css").split(`@media ${PHONE_PROFILE_QUERY} {`)[1]!.split("\n}")[0]!;
  assert.match(band, /\.workspace-split\[data-cols\] \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});

test("the pages do not call the computer a Windows PC: Bunny runs on a Mac as well", () => {
  const strays = pages.flatMap(([name, source]) => source.split("\n").flatMap((line, index) =>
    /Windows (PC|Host|account|workstation|drives)|DPAPI/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) ? [`${name}:${index + 1}`] : []));
  assert.deepEqual(strays, []);
});
