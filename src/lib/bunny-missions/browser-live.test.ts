import { test } from "node:test";
import assert from "node:assert/strict";
import { BrowserLive, stepText, type LivePage } from "./capabilities/browser-live.server.ts";

function fake(url = "https://shop.example/cart?token=abc") {
  const page = { closed: false, shots: 0, fail: false, url: () => url, title: async () => "Cart", isClosed: () => page.closed,
    screenshot: async (): Promise<Buffer> => { page.shots++; if (page.fail) throw new Error("busy"); return Buffer.from(`picture ${page.shots}`); } };
  return page;
}
const settle = () => new Promise((done) => setTimeout(done, 5));

test("browser view: steps are plain words, without typed text, queries or tokens", () => {
  assert.equal(stepText("browser.navigate", { url: "https://shop.example/cart?token=abc#x" }), "Opening shop.example/cart");
  assert.equal(stepText("browser.navigate", { url: "nonsense" }), "Opening a page");
  assert.equal(stepText("browser.type", { label: "Password", text: "hunter2" }), "Filling in “Password”");
  assert.equal(stepText("browser.type", { selector: "#q", text: "hunter2" }), "Filling in a field");
  assert.equal(stepText("browser.click", { role: "button", name: "Add  to\ncart" }), "Clicking “Add to cart”");
});

test("browser view: shows running and finished work, keeps the last picture and never changes a result", async () => {
  let now = 1_000; const live = new BrowserLive(() => now), page = fake("https://me:pw@shop.example/cart?token=abc#x");
  let finish!: () => void; const busy = new Promise<void>((done) => { finish = done; });
  const running = live.step({ kind: "mission", id: "m1" }, "browser.navigate", { url: "https://shop.example/" }, async (use) => { use(page, "chrome"); await busy; return { ok: true, value: 7 }; });
  assert.equal((await live.view()).sessions[0]!.steps[0]!.state, "running");
  assert.equal(page.shots, 0, "no picture unless one work is looked at");
  finish(); assert.deepEqual(await running, { ok: true, value: 7 }); await settle();
  let seen = await live.view("mission:m1");
  assert.deepEqual([seen.sessions[0]!.open, seen.sessions[0]!.browser, seen.sessions[0]!.title, seen.sessions[0]!.url, seen.sessions[0]!.steps[0]!.state], [true, "chrome", "Cart", "https://shop.example/cart", "done"]);
  assert.equal(Buffer.from(seen.picture!.data, "base64").toString(), "picture 1");
  now += 1_000; await live.view("mission:m1"); assert.equal(page.shots, 2, "a new picture when the old one is no longer fresh");
  await live.view("mission:m1"); assert.equal(page.shots, 2, "but not more often than that");
  page.fail = true; now += 1_000; assert.ok((await live.view("mission:m1")).picture, "a busy page keeps its last picture");
  page.closed = true; now += 1_000; seen = await live.view("mission:m1");
  assert.equal(seen.sessions[0]!.open, false); assert.equal(Buffer.from(seen.picture!.data, "base64").toString(), "picture 2");
  await assert.rejects(live.step({ kind: "mission", id: "m1" }, "browser.click", {}, async () => { throw new Error("no such button"); }), /no such button/);
  assert.equal((await live.view()).sessions[0]!.steps.at(-1)!.state, "failed");
});

test("browser view: nobody looking means no pictures, and a page that never answers holds up neither the work nor the view", { timeout: 10_000 }, async () => {
  let now = 1_000; const live = new BrowserLive(() => now), quiet = fake(), stuck = fake();
  const step = (page: LivePage) => live.step({ kind: "mission", id: "m" }, "browser.wait", {}, async (use) => { use(page, ""); return { ok: true }; });
  await step(quiet); await settle(); assert.equal(quiet.shots, 0);
  let asked = 0; stuck.title = () => { asked++; return new Promise<string>(() => {}); }; stuck.screenshot = () => new Promise<Buffer>(() => {});
  await live.view();
  const began = Date.now(); for (let i = 0; i < 5; i++) await step(stuck);
  assert.ok(Date.now() - began < 500, "steps do not wait for a picture");
  now += 1_000; assert.equal((await live.view("mission:m")).picture, null); assert.ok(Date.now() - began < 5_000);
  assert.equal(asked, 1, "a stuck page is not asked again and again");
  await step(quiet); assert.ok((await live.view("mission:m")).picture, "the next page is shown again");
});

test("browser view: a page belongs to the work that used it last, also while a picture is being taken", { timeout: 10_000 }, async () => {
  let now = 1_000; const live = new BrowserLive(() => now), page = fake();
  const step = (id: string) => live.step({ kind: "mission", id }, "browser.navigate", {}, async (use) => { use(page, ""); return { ok: true }; });
  await step("a"); const first = (await live.view("mission:a")).picture!;
  now += 1_000; let shoot!: (bytes: Buffer) => void; const slow = page.screenshot; page.screenshot = () => new Promise<Buffer>((done) => { shoot = done; });
  const looking = live.view("mission:a"); page.screenshot = slow; await step("b"); shoot(Buffer.from("page of b"));
  const seen = await looking;
  assert.equal(seen.picture!.data, first.data, "the picture of b is not shown as a's");
  assert.deepEqual(seen.sessions.map((one) => [one.workId, one.open]), [["b", true], ["a", false]]);
});

test("browser view: holds only the latest work", async () => {
  const live = new BrowserLive(() => 1), closed: LivePage = Object.assign(fake(), { closed: true }); closed.isClosed = () => true;
  for (let i = 0; i < 12; i++) for (let k = 0; k < (i === 11 ? 70 : 1); k++) await live.step({ kind: "ptask", id: String(i) }, "browser.read", {}, async (use) => { use(closed, ""); return { ok: true }; });
  const { sessions, picture } = await live.view();
  assert.equal(sessions.length, 8); assert.equal(sessions[0]!.workId, "11"); assert.equal(sessions[0]!.steps.length, 60); assert.equal(picture, null);
  assert.equal((await live.view("ptask:none")).picture, null);
});
