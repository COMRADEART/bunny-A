import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GoalEngine, sameAim, sameWork, type GoalDeps } from "./goal-run.server.ts";
import { averageScore, bestModel, BROKEN, BUILD_PROBE, FIX_PROBE, ModelLab, type LabScore } from "./model-lab.server.ts";
import { changedWords, tryPage } from "./page-check.server.ts";

const live = new AbortController().signal;
const page = (body: string) => new Map([["index.html", body]]);
const browser = await tryPage(page("<p>hi</p>"), live, { play: false });
const skip = browser ? false : "no test browser on this computer";
const score = (model: string, values: Partial<LabScore>): LabScore => ({ model, size: 1, plan: 0, code: 0, review: 0, tokensPerSecond: 1, error: null, testedAt: 1, detail: [], ...values });

const APPLES = `<!DOCTYPE html><html><body><canvas id="c" width="600" height="400"></canvas><button id="s">Start</button><script>
const g = window.game = { basket: { x: 260, y: 370, width: 80, height: 20 }, apples: [], score: 0, lives: 3 }, keys = {}, ctx = document.getElementById("c").getContext("2d");
let on = false, last = 0, next = 0;
addEventListener("keydown", (e) => keys[e.key] = true); addEventListener("keyup", (e) => keys[e.key] = false);
document.getElementById("s").onclick = () => { on = true; g.score = 0; g.lives = 3; g.apples.length = 0; };
function frame(t) { const dt = Math.min(0.05, (t - last) / 1000); last = t;
  if (on) { if (keys.ArrowRight) g.basket.x += 300 * dt; if (keys.ArrowLeft) g.basket.x -= 300 * dt;
    if (t > next) { next = t + 1000; g.apples.push({ x: Math.random() * 580, y: 0, size: 20, pace: 120 }); }
    for (let i = g.apples.length - 1; i >= 0; i--) { const a = g.apples[i], b = g.basket; a.y += a.pace * dt;
      if (a.x < b.x + b.width && a.x + a.size > b.x && a.y < b.y + b.height && a.y + a.size > b.y) { g.apples.splice(i, 1); g.score++; }
      else if (a.y > 400) { g.apples.splice(i, 1); if (--g.lives <= 0) on = false; } } }
  ctx.clearRect(0, 0, 600, 400); ctx.fillRect(g.basket.x, g.basket.y, g.basket.width, g.basket.height); for (const a of g.apples) ctx.fillRect(a.x, a.y, a.size, a.size); if (!on) ctx.fillText(g.lives ? "Press Start" : "Game over", 250, 200);
  requestAnimationFrame(frame); }
requestAnimationFrame(frame);</script></body></html>`;

test("page check: a correct game passes every measurement", { skip }, async () => {
  const result = await tryPage(page(APPLES), live, { probe: BUILD_PROBE });
  assert.deepEqual(result, { problems: [], log: [], probe: { state: 1, moves: 1, falls: 1, catches: 1, loses: 1 } });
});
test("page check: the broken game fails, and its right repair passes", { skip }, async () => {
  const [bad, good] = await Promise.all([tryPage(BROKEN, live, { probe: FIX_PROBE }), tryPage(new Map([
    ["index.html", BROKEN.get("index.html")!],
    ["effects.js", `${BROKEN.get("effects.js")}function updateParticles() { for (let i = particles.length - 1; i >= 0; i--) { const p = particles[i]; p.x += p.vx; p.y += p.vy; p.life -= 0.02; if (p.life <= 0) particles.splice(i, 1); } }\n`],
    ["game.js", BROKEN.get("game.js")!.replace("let particles = [];\n", "").replace("window.innerWidth / window.innerHeight", "window.innerWidth - 40").replace(/\b([ab])\.w\b/g, "$1.width").replace(/\b([ab])\.h\b/g, "$1.height").replace('getElementById("score")', 'getElementById("score-display")')],
  ]), live, { probe: FIX_PROBE })]);
  assert.match(bad!.problems[0]!, /'particles' has already been declared \(game\.js line 1/);
  assert.deepEqual(good, { problems: [], log: [], probe: { moves: 1, hits: 1, shown: 1, wide: 1, particles: 1, gone: 1 } });
});
const TODO = `<!DOCTYPE html><html><body><form id="f"><input id="t" required><button>Add</button></form><p id="left"></p>
<button class="tab" data-show="all">All</button><button class="tab" data-show="done">Done</button><ul id="list"></ul><script>
let items = JSON.parse(localStorage.getItem("items") || "[]"), show = "all"; const $ = (id) => document.getElementById(id);
function save() { localStorage.setItem("items", JSON.stringify(items)); draw(); }
function draw() { $("list").innerHTML = ""; for (const item of items.filter((i) => show === "all" || i.done)) { const li = document.createElement("li"), box = document.createElement("input"), del = document.createElement("button");
  box.type = "checkbox"; box.checked = item.done; box.onchange = () => { item.done = box.checked; save(); }; del.textContent = "Delete"; del.onclick = () => { items = items.filter((i) => i !== item); save(); }; li.append(item.text, box, del); $("list").append(li); }
  $("left").textContent = items.filter((i) => !i.done).length + " left"; }
$("f").onsubmit = (e) => { e.preventDefault(); items.push({ text: $("t").value, done: false }); $("t").value = ""; save(); };
document.querySelectorAll(".tab").forEach((b) => b.onclick = () => { show = b.dataset.show; draw(); }); draw();</script></body></html>`;
test("page check: an ordinary page is used too: its form, its buttons, and what it remembers", { skip, timeout: 60_000 }, async () => {
  const but = (from: string, to: string) => { assert.ok(TODO.includes(from), from); return tryPage(page(TODO.replace(from, to)), live); };
  const quiet = (body: string) => tryPage(page(body), live);
  const [good, add, idle, del, tick, tab, saved, contact, settings, limits] = await Promise.all([
    tryPage(page(TODO), live), but("items.push(", "itms.push("), but("items.push({ text: $(\"t\").value, done: false }); $(\"t\").value = \"\"; save();", "$(\"t\").value = \"\";"), but("items = items.filter((i) => i !== item)", "items.remove(item)"),
    but("item.done = box.checked;", "item.state.done = box.checked;"), but("show = b.dataset.show;", "shw.x = 1;"), but("show = \"all\";", "show = \"all\"; if (items.length) items[0].tags.join();"),
    quiet(`<form><input name="a"><button>Send</button></form>`),
    quiet(`<form onsubmit="event.preventDefault(); localStorage.name = document.querySelector('input').value"><input><button>Save</button></form>`),
    quiet(`<form onsubmit="event.preventDefault(); if (document.querySelector('input').validity.valid) document.body.append('ok')"><input type="number" min="40" max="50" required><input type="email" required><input pattern="[A-Z]{9}" required><button>Go</button></form>`),
  ]);
  assert.deepEqual(good!.problems, []);
  assert.match(good!.log.join("\n"), /Pressed "Delete" next to "Eggs" -> .*\n.*Pressed the checkbox next to "Bread ?Delete" -> /, "the reader is told which one");
  assert.match(add!.problems.join(), /itms is not defined/);
  assert.match(idle!.problems.join(), /"Add" changes nothing/);
  assert.match(del!.problems.join(), /items\.remove is not a function/);
  assert.match(tick!.problems.join(), /setting 'done'/);
  assert.match(tab!.problems.join(), /shw is not defined/);
  assert.match(saved!.problems.join(), /reading 'join'/, "seen only when the page opens again with saved data");
  for (const fine of [contact, settings, limits]) assert.deepEqual(fine!.problems, [], "no false alarm");
});
const SPEND = `<!DOCTYPE html><html><body><form id="f"><input id="n" required><input id="a" type="number" required><select id="k"><option value="">Pick one</option><option>Food</option><option>Travel</option></select><button>Add</button></form>
<select id="show"><option value="all">All kinds</option><option>Food</option><option>Travel</option></select><p id="sum"></p><ul id="list"></ul><script>const items = [], $ = (id) => document.getElementById(id);
function draw() { const seen = items.filter((i) => $("show").value === "all" || i.kind === $("show").value); $("list").innerHTML = seen.map((i) => "<li>" + i.name + "</li>").join(""); $("sum").textContent = "Total " + seen.reduce((t, i) => t + i.cost, 0); }
$("show").onchange = draw; $("f").onsubmit = (e) => { e.preventDefault(); items.push({ name: $("n").value, cost: +$("a").value, kind: $("k").value }); draw(); }; draw();</script></body></html>`;
test("page check: lists to choose from are used as well", { skip }, async () => {
  const [good, bad] = await Promise.all([tryPage(page(SPEND), live), tryPage(page(SPEND.replace("i.kind === $", "i.sort.kind === $")), live)]);
  assert.deepEqual(good!.problems, []);
  const log = good!.log.join("\n");
  assert.match(log, /Typed Bread, 16, Travel and pressed "Add"/, "entries differ, so that a filter and a sum can be seen to work");
  assert.match(log, /Chose "Food" from a list -> .*Total 17 Eggs$/m);
  assert.match(log, /Chose "Travel" from a list -> .*Total 16 Bread$/m);
  assert.match(log, /Chose "All kinds" from a list -> .*Total 33 Bread Eggs$/m);
  assert.match(bad!.problems.join(), /reading 'kind'/);
});
const CARDS = (click: string) => `<!doctype html><html><head><style>.card{cursor:pointer;display:inline-block;width:60px;height:60px}</style></head><body><p id="moves">Moves: 0</p><div id="board"></div><script>
let open = [], moves = 0;
["A","B","C","A","D","C","B","D"].forEach((face) => {
  const card = document.createElement("div"); card.className = "card"; card.innerHTML = "<span>" + face + "</span>";
  card.addEventListener("click", () => { ${click} });
  document.getElementById("board").append(card);
});
</script></body></html>`;
const FLIP = `if (open.length === 2 || card.classList.length > 1) return;
  card.classList.add("flipped"); open.push(card); if (open.length < 2) return;
  document.getElementById("moves").textContent = "Moves: " + ++moves;
  if (open[0].textContent === open[1].textContent) { open.forEach((c) => { c.className = "card matched"; }); open = []; }
  else setTimeout(() => { open.forEach((c) => { c.className = "card"; }); open = []; }, 600);`;
const CATALOGUE = (find: string, attributes = 'id="q" placeholder="Search heroes..."') => `<!doctype html><html><body><h1>Heroes</h1><input ${attributes}><select id="t"><option value="">All teams</option><option>Sea</option><option>Sky</option></select><p id="n"></p><div id="g"></div><script>
const all = [["Namor", "Sea"], ["Triton", "Sea"], ["Falcon", "Sky"]], q = document.querySelector("input"), t = document.getElementById("t");
const show = () => { const some = all.filter(([name, team]) => (!t.value || team === t.value) && ${find}); document.getElementById("n").textContent = some.length + " of 3"; document.getElementById("g").innerHTML = some.map(([name, team]) => "<div><h2>" + name + "</h2>" + team + "</div>").join(""); };
q.oninput = t.onchange = show; show();</script></body></html>`;
test("page check: a search is tried with a word from the page and emptied before the lists are used", { skip }, async () => {
  const works = "name.toLowerCase().includes(q.value.toLowerCase())";
  const [good, typed, dead] = await Promise.all([CATALOGUE(works), CATALOGUE(works, 'type="search"'), CATALOGUE("true")].map((body) => tryPage(page(body), live)));
  for (const seen of [good, typed]) {
    const log = seen!.log.join("\n");
    assert.deepEqual(seen!.problems, []);
    assert.match(log, /Searched for "Falcon" -> Heroes .*1 of 3 Falcon Sky\nEmptied the search -> Heroes .*3 of 3 Namor/);
    assert.match(log, /Chose "Sea" from a list -> Heroes .*2 of 3 Namor Sea Triton Sea/, "a word left in the search would hide everything");
  }
  assert.match(dead!.log.join("\n"), /Searched for "Falcon" -> Heroes .*3 of 3 Namor/);
  // Not everything listed can be searched for: here the names, not the films below them nor the headings around them.
  const films = CATALOGUE(works).replace('"</h2>" + team', '"</h2>" + team + "<ul><li>Film of " + team + "</li></ul>"').replace("<h1>Heroes</h1>", "<h1>Heroes</h1><h3>Films</h3><h3>Teams</h3>");
  assert.match((await tryPage(page(films), live))!.log.join("\n"), /Searched for "Falcon" -> Heroes .*1 of 3 Falcon/);
  assert.match((await tryPage(page(films.replaceAll("h2>", "h4>")), live))!.log.join("\n"), /Searched for "Falcon" -> Heroes .*1 of 3 Falcon/);
});

test("page check: cards and squares that are not buttons are clicked as well", { skip, timeout: 60_000 }, async () => {
  const signal = new AbortController().signal, look = (html: string) => tryPage(new Map([["index.html", html]]), signal);
  const [good, settled, dead, squares] = await Promise.all([look(CARDS(FLIP)), look(CARDS(FLIP).replace("</style>", ".matched{cursor:default}</style>")), look(CARDS("")), look(`<!doctype html><html><body><div>${"<button class=cell onclick=\"this.textContent||=(window.n=!window.n)?'X':'O'\"></button>".repeat(9)}</div></body></html>`)]);
  assert.deepEqual(good!.problems, []);
  const log = good!.log.join("\n");
  assert.match(log, /Clicked card 1 of 8: it was "card", now it is "card flipped" -> .*\[1 "card flipped", 7 "card"\]/);
  assert.match(log, /Clicked card 8 of 8: it was "card", now it is "card flipped" -> Moves: 1 .*\[2 "card flipped", 6 "card"\]/);
  assert.match(log, /Nobody clicked for a moment: card 1 is now "card", card 8 is now "card", card 5 is now "card" -> Moves: 1 .*\[8 "card"\]/);
  assert.match(log, /Clicked two that are alike \(card 1 and 4\): they were "card", now they are "card matched" and "card matched" -> Moves: 2 .*2 "card matched"/);
  assert.match(settled!.log.join("\n"), /they were "card", now they are "card matched" and "card matched" -> .*\[2 "card matched", 6 "card"\]/, "a finished card that no longer asks to be clicked still counts");
  assert.match(dead!.problems.join(), /Clicking the 8 "card" parts changes nothing/);
  assert.deepEqual(squares!.problems, []);
  assert.match(squares!.log.join("\n"), /Clicked cell 9 of 9( \(row 3 of 3, column 3\))?: it stayed "cell" -> X O/);
});

test("page check: a greyed-out start button is not a fault, and a moment without clicks is called that", { skip }, async () => {
  const [grey, covered, cards] = await Promise.all([tryPage(page(`<p>Playing</p><button disabled>New Game</button>`), live),
    tryPage(page(`<button>New Game</button><div style="position:fixed;inset:0;background:red"></div>`), live), tryPage(page(CARDS("card.classList.add('taken');")), live)]);
  assert.deepEqual(grey!.problems, []);
  assert.match(covered!.problems.join(), /did not answer a click/);
  assert.match(cards!.log.join("\n"), /Nobody clicked for a moment, and nothing changed: card 1 is still "card taken"/);
});

const BOARD = (answers: boolean) => `<!doctype html><html><head><style>.cell{width:60px;height:60px}</style></head><body><p id="s">Your turn</p><p id="w"></p><div>${"<button class=cell></button>".repeat(9)}</div><button id="n">New round</button><script>
const cells = [...document.querySelectorAll(".cell")], L = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]], say = (t) => { document.getElementById("s").textContent = t; };
let over = false, wins = +(localStorage.wins || 0); const show = () => { document.getElementById("w").textContent = "Wins: " + wins; }; show();
const put = (c, v) => { c.textContent = v; c.className = "cell " + v; if (L.some((l) => l.every((i) => cells[i].textContent === v))) { over = true; if (v === "x") localStorage.wins = ++wins; show(); say(v + " wins!"); } else if (cells.every((c) => c.textContent)) { over = true; say("Draw!"); } };
cells.forEach((c) => c.onclick = () => { if (over || c.textContent) return; put(c, "x"); if (!over && ${answers}) put([4, 0, 2, 6, 8, 1, 3, 5, 7].map((i) => cells[i]).find((c) => !c.textContent), "o"); });
document.getElementById("n").onclick = () => { over = false; cells.forEach((c) => { c.textContent = ""; c.className = "cell"; }); say("Your turn"); };</script></body></html>`;
test("page check: a game is played to its end, started again and opened again", { skip, timeout: 60_000 }, async () => {
  const win = FLIP.replace('open = []; }', 'open = []; if (!document.querySelector(".card:not(.matched)")) { document.getElementById("moves").textContent = "You won!"; localStorage.best = moves; } }');
  assert.notEqual(win, FLIP);
  const [cards, board, alone] = await Promise.all([tryPage(page(CARDS(win)), live), tryPage(page(BOARD(true)), live), tryPage(page(BOARD(false)), live)]);
  for (const seen of [cards, board, alone]) assert.deepEqual(seen!.problems, []);
  assert.match(cards!.log.join("\n"), /Opened all the other pairs as well, so all 8 are open and the game is finished -> You won! .*\[8 "card matched"\]/);
  assert.match(board!.log.join("\n"), /Kept clicking the ones still free, \d more, until the game was over or nothing was free -> (x wins!|o wins!|Draw!)/);
  assert.match(alone!.log.join("\n"), /Nobody clicked for a moment, and nothing changed: .*\. Every sign on the board is the same: 3 times "x" -> /);
  assert.doesNotMatch(board!.log.join("\n") + cards!.log.join("\n"), /Every sign/);
  assert.match(board!.log.join("\n"), /Pressed "New round" -> Your turn .*\nOpened the page again -> Your turn/);
  assert.match(alone!.log.join("\n"), /Clicked cell 5 of 9.*: .* -> x wins! Wins: 1 x x x New round \[3 "cell x", 6 "cell"\]/);
  assert.doesNotMatch(board!.log.join("\n"), /that are alike|Pressed "[xo]"/, "squares are not cards, nor separate buttons");
  assert.match(alone!.log.at(-1)!, /^Opened the page again -> Your turn Wins: 1/);
});

const DROP = `<!doctype html><html><head><style>.cell{display:inline-block;width:40px;height:40px;cursor:pointer}.cell:hover{transform:translateY(-6px)}</style></head><body><p id="s">red's turn</p><div id="b" style="width:300px">${"<div class=cell></div>".repeat(42)}</div><script>
const cells = [...document.querySelectorAll(".cell")]; let turn = "red";
cells.forEach((c, i) => c.onclick = () => { for (let r = 5; r >= 0; r--) { const at = cells[r * 7 + i % 7]; if (at.className !== "cell") continue; at.className = "cell " + turn; turn = turn === "red" ? "yellow" : "red"; document.getElementById("s").textContent = turn + "'s turn"; return; } });</script></body></html>`;
test("page check: what a click does elsewhere on the board is told too", { skip }, async () => {
  const log = (await tryPage(page(DROP), live))!.log.join("\n");
  assert.match(log, /Clicked cell 1 of 42 \(row 1 of 6, column 1\): cell 36 \(row 6 of 6, column 1\) went from "cell" to "cell red" -> yellow's turn/);
  assert.match(log, /Nobody clicked for a moment, and nothing changed: cell 42 is still "cell yellow" -> /, "a square nobody took is not news");
  assert.match(log, /Clicked cell 42 of 42 \(row 6 of 6, column 7\): it was "cell", now it is "cell yellow" -> red's turn/);
  assert.match(log, /Kept clicking the ones still free, 9 more, and stopped there with the game still going -> /);
});

const TIMER = `<!doctype html><html><body><p id="d">00:30</p><label>Minutes <input type="number" id="m" min="0" max="99" value="0"></label><label>Seconds <input type="number" id="s" min="0" max="59" value="30"></label>
<button id="go">Start</button><button id="hold">Pause</button><button id="back">Reset</button><p id="say"></p><script>
const el = (id) => document.getElementById(id), show = () => { el("d").textContent = String(Math.floor(left / 60)).padStart(2, "0") + ":" + String(left % 60).padStart(2, "0"); };
let left = 30, timer = null; const set = () => { left = el("m").value * 60 + +el("s").value; show(); }, stop = () => { clearInterval(timer); timer = null; };
el("m").oninput = el("s").oninput = () => { stop(); set(); };
el("go").onclick = () => { el("say").textContent = ""; if (timer || !left) return; timer = setInterval(() => { left--; show(); if (!left) { stop(); el("say").textContent = "Time is up!"; } }, 1000); };
el("hold").onclick = () => stop(); el("back").onclick = () => { stop(); el("say").textContent = ""; set(); };</script></body></html>`;
const without = (code: string, instead = "") => { assert.ok(TIMER.includes(code)); return page(TIMER.replace(code, instead)); };
test("page check: a timer is watched while it runs, is paused, goes on and ends", { skip, timeout: 60_000 }, async () => {
  const [good, still, runaway, silent] = await Promise.all([page(TIMER), without("left--;"), without('el("hold").onclick = () => stop();'), without('el("say").textContent = "Time is up!";')].map((files) => tryPage(files, live)));
  const log = good!.log.join("\n");
  assert.deepEqual(good!.problems, []);
  assert.match(log, /Pressed "Start" and waited 2 seconds: the time went from 42:17 to 42:1[45] -> /);
  assert.match(log, /Pressed "Pause" and waited 2 seconds: the time stayed at 42:1[345] -> /);
  assert.match(log, /Pressed "Start" again and waited 2 seconds: the time went from 42:1[345] to 42:1[0-3] -> /);
  assert.match(log, /Set the time to 3 seconds, pressed "Start" and waited until it ran out: the time went from 00:03 to 00:00 -> 00:00 .*Time is up!/);
  assert.doesNotMatch(log, /Pressed "(Start|Pause)" -> /, "pressed without waiting, a timer looks as if it stood still");
  assert.match(still!.problems.join(), /After pressing "Start" the time stays at 42:17/);
  assert.match(runaway!.log.join("\n"), /Pressed "Pause" and waited 2 seconds: the time went from 42:1[345] to 42:1[0-3] -> /);
  assert.match(silent!.log.join("\n"), /waited until it ran out: the time went from 00:03 to 00:00\. Apart from the time, nothing on the page changed -> (?!.*Time is up)/);
});
test("page check: what a reader would miss about a timer is said outright", { skip, timeout: 60_000 }, async () => {
  const keeps = TIMER.replace("let left = 30, timer = null;", 'let left = 30, timer = null; el("s").value = localStorage.s ?? 30;').replace("const set = () => {", "const set = () => { localStorage.s = el(\"s\").value;").replace("</script>", "set();</script>");
  const [good, silent, hasty, kept] = await Promise.all([page(TIMER), without('el("say").textContent = "Time is up!";'), without("left--;", "left = Math.max(0, left - 2);"), page(keeps)].map(async (files) => (await tryPage(files, live))!.log.join("\n")));
  assert.match(good!, /^Opened and pressed "Start" -> 00:2\d/, "or the running time looks like a setting");
  assert.doesNotMatch(good!, /^Opened the page again -> 00:30/m, "nothing was entered yet that could have been kept");
  assert.match(silent!, /from 00:03 to 00:00\. Apart from the time, nothing on the page changed -> /);
  assert.match(hasty!, /from 42:17 to 42:13, which is too fast: 4 seconds went by in 2 -> /);
  assert.doesNotMatch(good!, /Apart from the time|too fast/);
  assert.match(good!, /Opened the page again, after 3 seconds had been set -> 00:30/);
  assert.match(kept!, /Opened the page again, after 3 seconds had been set -> 00:03/);
});
test("page check: on a long page the log says what a click brought up", { skip, timeout: 60_000 }, async () => {
  const cards = Array.from({ length: 40 }, (_, i) => `<article role="button" class="card" onclick="document.getElementById('d').hidden=false">Animal ${i} lives somewhere</article>`).join("");
  const log = (await tryPage(page(`<!doctype html><html><body><h1>Animals</h1>${cards}<button onclick="1">Idle</button><div id="d" hidden><p>Eats leaves all day</p></div></body></html>`), live))!.log;
  const card = log.find((line) => /Pressed "Animal/.test(line)), idle = log.find((line) => /Pressed "Idle"/.test(line));
  assert.match(card!, /\[new on the page: Eats leaves all day\]/);
  assert.match(idle!, /\[the page shows the same as before\]/);
  assert.doesNotMatch(log[0]!, /new on the page|same as before/);
});
test("what came and went on a page is listed in its order, and what only moved is not listed", () => {
  const entry = (name: string) => [name, "1 step", "Edit", "Delete"], eggs = entry("Eggs");
  assert.deepEqual(changedWords(["Top", ...eggs, "1 entry"], ["Top", ...entry("Milk"), ...entry("Bread"), ...eggs, "3 entries"]), { fresh: [...entry("Milk"), ...entry("Bread"), "3 entries"], gone: ["1 entry"] });
  assert.deepEqual(changedWords([...entry("Milk"), ...eggs], eggs), { fresh: [], gone: entry("Milk") });
  assert.deepEqual(changedWords(["A", "B", "C"], ["C", "A", "B"]), { fresh: [], gone: [] }, "sorted anew");
  assert.deepEqual(changedWords(["A", "B"], ["A", "B"]), { fresh: [], gone: [] });
  const many = Array.from({ length: 3_000 }, (_, i) => `row ${i}`);
  assert.deepEqual(changedWords(["x", ...many], [...many, "y"]), { fresh: ["y"], gone: ["x"] }, "too long to compare in order");
});
test("page check: a long page that scrolls when a key is pressed has not answered it", { skip, timeout: 60_000 }, async () => {
  const long = '<div style="height:900px"></div>';
  const chart = `<!doctype html><html><body><form id="f"><input id="n" placeholder="Name" required><button>Add</button></form><canvas id="c" width="400" height="200"></canvas><ul id="l"></ul>${long}<script>
    const draw = () => { const g = c.getContext("2d"); g.clearRect(0, 0, 400, 200); g.fillRect(0, 0, 40 * l.children.length + 5, 20); }; f.onsubmit = (event) => { event.preventDefault(); l.append(Object.assign(document.createElement("li"), { textContent: n.value })); f.reset(); draw(); }; draw();
  </script></body></html>`;
  const game = (answer: string) => `<!doctype html><html><body><button onclick="on = true">Start</button><canvas id="c" width="400" height="300"></canvas>${long}<script>
    let on = false, x = 10; const draw = () => { const g = c.getContext("2d"); g.clearRect(0, 0, 400, 300); g.fillRect(x, 10, 30, 30); }; addEventListener("keydown", () => { ${answer} draw(); }); draw();
  </script></body></html>`;
  const [tool, dead, alive] = await Promise.all([chart, game(""), game("if (on) x += 20;")].map((html) => tryPage(page(html), live)));
  assert.match(tool!.log.join("\n"), /Typed Milk and pressed "Add" -> .*Milk/, "a tool with a chart is used, not played");
  assert.match(dead!.problems.join("\n"), /After starting, the picture never changes/);
  assert.deepEqual(alive!.problems, []);
});
test("page check: a difference nobody can see is no answer to a key, and neither is a chart that moves by itself", { skip, timeout: 60_000 }, async () => {
  const paint = "let shade = 200; const draw = () => { const g = c.getContext('2d'); g.fillStyle = `rgb(${shade},200,200)`; g.fillRect(0, 0, 400, 300); }; draw();";
  const dead = `<!doctype html><html><body><button onclick="1">Start</button><canvas id="c" width="400" height="300"></canvas><script>${paint} addEventListener("keydown", () => { shade++; draw(); });</script></body></html>`;
  const chart = `<!doctype html><html><body><form id="f"><input id="n" placeholder="Name" required><button>Add</button></form><canvas id="c" width="400" height="300"></canvas><ul id="l"></ul><script>${paint}
    f.onsubmit = (event) => { event.preventDefault(); l.append(Object.assign(document.createElement("li"), { textContent: n.value })); f.reset(); }; setInterval(() => { shade = (shade + 40) % 250; draw(); }, 150);</script></body></html>`;
  const [still, tool] = await Promise.all([dead, chart].map((html) => tryPage(page(html), live)));
  assert.match(still!.problems.join("\n"), /After starting, the picture never changes/);
  assert.match(tool!.log.join("\n"), /Typed Milk and pressed "Add" -> .*Milk/);
});
test("page check: a game that is over right after its first key is a fault, and one that is lost later is not", { skip, timeout: 60_000 }, async () => {
  const snake = (allowed: string, options: { button?: boolean; drawn?: boolean } = {}) => page(`<!doctype html><html><body>${options.button ? '<button id="go">Start</button>' : ""}<canvas id="c" width="400" height="400"></canvas><p id="m">Arrow keys steer</p><script>
    const g = c.getContext("2d"), ways = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    let body = [[10, 10], [9, 10], [8, 10]], way = null, over = false, ready = ${!options.button};
    const draw = () => { g.fillStyle = "#fff"; g.fillRect(0, 0, 400, 400); g.fillStyle = "#070"; for (const [x, y] of body) g.fillRect(x * 20, y * 20, 18, 18); if (over) { ${options.drawn ? 'g.fillText("GAME OVER", 150, 200);' : 'm.textContent = "Game over";'} } };
    addEventListener("keydown", (event) => { const next = ways[event.key]; if (!next || over || !ready) return; if (${allowed}) way = next; });
    ${options.button ? "go.onclick = () => { ready = true; };" : ""}
    setInterval(() => { if (!way || over) return; const head = [body[0][0] + way[0], body[0][1] + way[1]]; if (head.some((n) => n < 0 || n > 19) || body.some(([x, y]) => x === head[0] && y === head[1])) over = true; else { body.unshift(head); body.pop(); } draw(); }, 100); draw();
  </script></body></html>`);
  const turns = "!(way ? way[0] === -next[0] && way[1] === -next[1] : next[0] === -1)";
  const [bad, started, drawn, good] = await Promise.all([snake("true"), snake("true", { button: true }), snake("true", { drawn: true }), snake(turns)].map((files) => tryPage(files, live)));
  for (const found of [bad!, started!, drawn!]) assert.deepEqual(found.problems, ["Pressing ArrowLeft as the first key ends the game at once. After ArrowUp, ArrowDown and ArrowRight it goes on."]);
  assert.deepEqual(good!.problems, []);
});
test("page check: after a quiz the name is saved, looked for again, and the quiz started anew", { skip, timeout: 90_000 }, async () => {
  const quiz = (options: { keeps?: boolean; shown?: boolean; again?: string }) => page(`<!doctype html><html><body><h1>Quiz</h1><div id="a"></div><script>
    const all = [["Two and two?", "4", "5"], ["Three and three?", "6", "7"], ["Four and four?", "8", "9"]]; let at = 0, points = 0, best = ${options.keeps ? 'JSON.parse(localStorage.best || "[]")' : "[]"};
    const list = () => "<ol>" + best.map((one) => "<li>" + one + "</li>").join("") + "</ol>";
    const ask = () => { const [q, ...say] = all[at]; a.innerHTML = "<p>Question " + (at + 1) + " of 3</p><h2>" + q + "</h2>" + say.map((one) => "<button class=x>" + one + "</button>").join("") + "<p id=f></p>" + ${options.shown ? "list()" : '""'};
      a.querySelectorAll(".x").forEach((item) => item.onclick = () => { const right = item.textContent === say[0]; points += right; f.innerHTML = (right ? "Correct!" : "Wrong.") + "<button id=n>Next</button>"; n.onclick = () => { at++; at < 3 ? ask() : done(); }; }); };
    const done = () => { a.innerHTML = "<h2>You scored " + points + " of 3</h2><input id=who placeholder='Your name'><button id=s>Save score</button><button id=p>Play again</button>" + list();
      s.onclick = () => { best.push(who.value + " " + points); localStorage.best = JSON.stringify(best); a.querySelector("ol").outerHTML = list(); }; p.onclick = () => { ${options.again ?? "at = 0; points = 0; ask();"} }; }; ask();
  </script></body></html>`);
  const [good, shown, forgets, stuck] = (await Promise.all([quiz({ keeps: true }), quiz({ keeps: true, shown: true }), quiz({}), quiz({ keeps: true, again: "" })].map((files) => tryPage(files, live)))).map((result) => result!.log.join("\n"));
  assert.match(good!, /Typed Milk and pressed "Save score" -> .*Milk 2/);
  assert.match(good!, /Pressed "Play again" -> .*Question 1 of 3/);
  assert.match(good!, /Opened the page again and answered the quiz once more: "Milk", saved before, is still there -> .*You scored/);
  assert.match(shown!, /Opened the page again after the quiz: "Milk", saved before, is still there -> /);
  assert.doesNotMatch(shown!, /once more/, "seen at once, it need not be looked for");
  assert.match(forgets!, /answered the quiz once more, BUT "Milk", saved before, is gone -> /);
  assert.match(stuck!, /Pressed "Play again", BUT no question is asked -> /);
});
test("page check: a page that only has a search is tried with it", { skip, timeout: 60_000 }, async () => {
  const { log } = (await tryPage(page(`<!doctype html><html><body><h1>Shops</h1><form id="f"><input id="q" type="search" placeholder="Search a town"><button>Look</button></form><p id="r"></p><script>f.onsubmit = (event) => { event.preventDefault(); r.textContent = "Shops in " + q.value; };</script></body></html>`), live))!;
  assert.match(log.join("\n"), /Typed Milk and pressed "Look" -> .*Shops in Milk/);
});
test("page check: entries that come back are listed whole, though they share words with one that stayed", { skip, timeout: 60_000 }, async () => {
  const intro = "Write down what is in the cupboard and find it again whenever it is needed. ".repeat(4);
  const { log } = (await tryPage(page(`<!doctype html><html><body><h1>Cupboard</h1><p>${intro}</p><form id="f"><input id="n" placeholder="Name" required><button>Add</button></form><input id="q" type="search" placeholder="Search"><div id="l"></div><script>
    const all = JSON.parse(localStorage.all ?? "[]"), draw = () => { l.innerHTML = ""; for (const name of all.filter((one) => one.toLowerCase().includes(q.value.toLowerCase()))) { const item = document.createElement("div"); item.innerHTML = "<h3></h3><p>1 piece left</p><button type=button>Keep</button>"; item.firstChild.textContent = name; l.append(item); } };
    f.onsubmit = (event) => { event.preventDefault(); all.push(n.value); localStorage.all = JSON.stringify(all); f.reset(); draw(); }; q.oninput = draw; draw();
  </script></body></html>`), live))!;
  assert.match(log[1]!, /^Typed Milk and pressed "Add"/, "nothing is typed in the search, or it hides what is added next");
  const back = log.find((line) => line.startsWith("Emptied the search"));
  assert.match(back ?? log.join("\n"), /\[new on the page: (\S+) 1 piece left Keep (?!\1)\S+ 1 piece left Keep\]/);
});
test("page check: a stopwatch that shows hundredths is not called too fast", { skip, timeout: 60_000 }, async () => {
  const { log } = (await tryPage(page(`<!doctype html><html><body><p id="d">00:01</p><button id="g">Start</button><script>g.onclick = () => { const from = Date.now(); setInterval(() => { const past = Date.now() - from; d.textContent = [past / 1000, past % 1000 / 10].map((part) => String(Math.floor(part)).padStart(2, "0")).join(":"); }, 30); };</script></body></html>`), live))!;
  assert.match(log.join("\n"), /waited 2 seconds: the time went from/);
  assert.doesNotMatch(log.join("\n"), /too fast/);
});
test("page check: a question a page asks is answered yes and written down", { skip, timeout: 60_000 }, async () => {
  const log = (await tryPage(page(`<!doctype html><html><body><p id="a">Milk</p><button onclick="if (confirm('Delete Milk?')) a.remove()">Delete</button><p id="n">no name</p><button onclick="n.textContent = prompt('New name?') || 'cancelled'">Rename</button><button onclick="alert('Saved!')">Save</button></body></html>`), live))!.log;
  const line = (name: string) => log.find((item) => item.startsWith(`Pressed "${name}"`))!;
  assert.match(line("Delete"), /\[the page asked "Delete Milk\?" and was answered yes\]/);
  assert.doesNotMatch(line("Delete"), /-> .*Milk .*\[/, "it is gone from the page");
  assert.match(line("Rename"), /\[the page asked "New name\?" and was answered "Sample"\]/);
  assert.match(line("Rename"), /-> .*Sample.*\[/);
  assert.match(line("Save"), /\[a message box said "Saved!"\]/);
});
const DRAWING = `<!doctype html><html><body><button id="u" aria-label="Undo">↶</button><button id="r" title="Redo">↷</button><button id="e">Eraser</button><button id="x">Clear</button><canvas id="c" width="600" height="400"></canvas><script>
const g = c.getContext("2d"), past = [], next = []; let on = false, rub = false; const keep = () => { localStorage.d = c.toDataURL(); }, copy = () => g.getImageData(0, 0, 600, 400);
c.onpointerdown = (e) => { past.push(copy()); on = true; g.globalCompositeOperation = rub ? "destination-out" : "source-over"; g.lineWidth = rub ? 30 : 8; g.beginPath(); g.moveTo(e.offsetX, e.offsetY); };
c.onpointermove = (e) => { if (!on) return; g.lineTo(e.offsetX, e.offsetY); g.stroke(); }; onpointerup = () => { on = false; keep(); };
u.onclick = () => { if (past.length) { next.push(copy()); g.putImageData(past.pop(), 0, 0); keep(); } }; r.onclick = () => { if (next.length) { past.push(copy()); g.putImageData(next.pop(), 0, 0); keep(); } };
e.onclick = () => { rub = !rub; }; x.onclick = () => { g.clearRect(0, 0, 600, 400); keep(); };
if (localStorage.d) { const i = new Image(); i.onload = () => g.drawImage(i, 0, 0); i.src = localStorage.d; }</script></body></html>`;
test("page check: a drawing page is drawn on, not judged as a game that stands still", { skip, timeout: 60_000 }, async () => {
  const broken = (code: string, instead = "") => { assert.ok(DRAWING.includes(code)); return page(DRAWING.replace(code, instead)); };
  const [good, dead, noUndo, forgets] = await Promise.all([page(DRAWING), broken("g.stroke();"), broken("g.putImageData(past.pop(), 0, 0);"), broken("i.src = localStorage.d;")].map((files) => tryPage(files, live)));
  const log = good!.log.join("\n");
  assert.deepEqual(good!.problems, []);
  assert.match(log, /Dragged the mouse across the picture: something was drawn/);
  assert.match(log, /Pressed "Undo": the picture is as it was before the last stroke/);
  assert.match(log, /Pressed "Redo": the stroke is back/);
  assert.match(log, /Opened the page again: the drawing is still there/);
  assert.match(log, /Pressed "Eraser" and dragged along the same line: the picture changed/);
  assert.match(log, /Pressed "Clear": the picture is empty again/);
  assert.match(dead!.problems.join(), /Dragging the mouse across the picture draws nothing/);
  assert.match(noUndo!.log.join("\n"), /Pressed "Undo": the picture stayed the same/);
  assert.match(forgets!.log.join("\n"), /Opened the page again: the picture is empty again/);
});
test("page check: a picture that only stands there is fine, and one that stays empty is written down", { skip, timeout: 60_000 }, async () => {
  const chart = (draw: string) => page(`<!doctype html><html><body><h1>Rain per month</h1><canvas id="c" width="600" height="300"></canvas><script>const g = c.getContext("2d"); ${draw}</script></body></html>`);
  const [bars, empty] = await Promise.all([chart("g.fillRect(20, 50, 40, 200);"), chart("")].map((files) => tryPage(files, live)));
  assert.deepEqual(bars!.problems, []);
  assert.match(bars!.log.join("\n"), /Rain per month/);
  assert.deepEqual(empty!.problems, [], "the first step of a goal may leave it for a later one");
  assert.match(empty!.log.join("\n"), /The picture stays empty: nothing is ever drawn on it/);
});
test("page check: cards that can be dragged are dragged to another list and within their own", { skip, timeout: 60_000 }, async () => {
  const board = (drop: string, load = "JSON.parse(localStorage.b || 'null') ||") => page(`<!doctype html><html><head><style>.list{float:left;width:200px;min-height:200px;margin:10px;background:#eee}.card{margin:6px;padding:14px;background:#fff}</style></head><body><h1>Board</h1><div class="list"></div><div class="list"></div><script>
let b = ${load} [["Milk", "Bread", "Eggs"], []], held = null; const lists = [...document.querySelectorAll(".list")];
const draw = () => lists.forEach((list, i) => { list.innerHTML = ""; b[i].forEach((name) => { const card = document.createElement("div"); card.className = "card"; card.draggable = true; card.textContent = name; card.ondragstart = (e) => { held = name; e.dataTransfer.setData("text/plain", name); }; list.append(card); }); });
lists.forEach((list, i) => { list.ondragover = (e) => e.preventDefault(); list.ondrop = (e) => { e.preventDefault(); const over = e.target.closest(".card")?.textContent; if (over === held) return; ${drop} localStorage.b = JSON.stringify(b); draw(); }; }); draw();</script></body></html>`);
  const move = "b = b.map((all) => all.filter((name) => name !== held)); const at = b[i].indexOf(over); b[i].splice(at < 0 ? b[i].length : at + 1, 0, held);";
  const [good, dead, ends, forgets] = await Promise.all([board(move), board("return;"), board("if (b[i].includes(held)) return; " + move), board(move, "")].map((files) => tryPage(files, live)));
  const log = good!.log.join("\n");
  assert.deepEqual(good!.problems, []);
  assert.match(log, /Dragged "Milk" onto the last one of its own list: the order is now Bread, Eggs, Milk/);
  assert.match(log, /Dragged "Bread" to list 2 of 2: it is there now/);
  assert.match(log, /Opened the page again after dragging: everything is where it was put/);
  assert.match(dead!.log.join("\n"), /Dragged "Milk" to list 2 of 2: it did not move/);
  assert.match(ends!.log.join("\n"), /Dragged "Milk" onto the last one of its own list: the order stayed the same/);
  assert.match(forgets!.log.join("\n"), /Opened the page again after dragging: things are no longer where they were put/);
  assert.doesNotMatch((await tryPage(page(`<!doctype html><html><body><ul><li>Milk</li><li>Bread</li></ul><img alt="x"><a href="#a">Top</a></body></html>`), live))!.log.join(), /Dragged/, "nothing there is made to be dragged");
});
test("page check: a chart next to a form is not judged as a game, not even while it is hidden or small", { skip, timeout: 60_000 }, async () => {
  const chart = (style: string, code = "") => page(`<!doctype html><html><body><h1>Spending</h1><form id="f"><input id="n" type="number" placeholder="Amount" required><button>Add</button></form><p id="t"></p><canvas id="c" width="300" height="200" style="${style}"></canvas><script>
const all = []; ${code} f.onsubmit = (e) => { e.preventDefault(); all.push(+n.value); f.reset(); c.style.display = "block"; const g = c.getContext("2d"); g.clearRect(0, 0, 300, 200); all.forEach((one, i) => g.fillRect(i * 40, 0, 30, one)); t.textContent = all.length + " entries"; };</script></body></html>`);
  const checked = await Promise.all([chart("display:none"), chart("width:200px;height:60px"), chart("", 'addEventListener("keydown", (e) => { if (e.key === "Escape") f.reset(); }); c.addEventListener("pointerdown", () => {});')].map((files) => tryPage(files, live)));
  for (const one of checked) {
    assert.deepEqual(one!.problems, []);
    assert.match(one!.log.join("\n"), /pressed "Add" -> .*1 entries.*\[the picture changed\]/);
  }
  const game = await tryPage(page(`<button onclick="this.remove()">Start</button><canvas id="c" width="600" height="400" style="display:none"></canvas>`), live);
  assert.match(game!.problems.join(), /picture is only 0 by 0/, "a game must show its picture once it has started");
});
test("page check: a date that is filled in stays, and an empty one gets a day of this month", { skip, timeout: 60_000 }, async () => {
  const dated = (extra: string) => page(`<!doctype html><html><body><form id="f"><input id="n" placeholder="Name"><input id="d" type="date" ${extra}><button>Add</button></form><ul id="l"></ul><script>
const today = new Date(), month = today.getFullYear() + "-" + String(today.getMonth() + 1).padStart(2, "0"); if (d.dataset.filled) d.value = month + "-07";
f.onsubmit = (e) => { e.preventDefault(); if (d.value.startsWith(month) || d.min) l.insertAdjacentHTML("beforeend", "<li>" + n.value + " on day " + d.value.slice(8) + "</li>"); n.value = ""; };</script></body></html>`);
  const [filled, empty, later] = await Promise.all([dated('data-filled="1"'), dated(""), dated('min="2031-05-09"')].map((files) => tryPage(files, live)));
  assert.match(filled!.log.join("\n"), /Typed Milk and pressed "Add" -> .*Milk on day 07/);
  assert.match(empty!.log.join("\n"), /pressed "Add" -> .*Milk on day \d\d/);
  assert.match(later!.log.join("\n"), /Typed Milk, 2031-05-09 and pressed "Add" -> .*Milk on day 09/);
});
test("page check: something edited is changed and saved, not only opened", { skip, timeout: 60_000 }, async () => {
  const list = (save: string, inPlace: boolean) => page(`<!doctype html><html><body><form id="f"><input id="n" placeholder="Name" required><button id="s">Add</button></form><ul id="l"></ul><script>
let all = ["Milk", "Bread"], at = -1; const draw = () => { l.innerHTML = all.map((name, i) => "<li><span>" + name + "</span> <button type='button' title='Edit' onclick='edit(" + i + ")'>✎</button></li>").join(""); };
const change = (value) => { ${save} at = -1; draw(); };
function edit(i) { at = i; ${inPlace ? `const li = l.children[i]; li.innerHTML = "<input value='" + all[i] + "'><button type='button'>Save</button><button type='button'>Cancel</button>"; li.children[1].onclick = () => change(li.children[0].value); li.children[2].onclick = draw;` : `n.value = all[i]; s.textContent = "Save";`} }
f.onsubmit = (e) => { e.preventDefault(); if (at >= 0) change(n.value); else { all.push(n.value); draw(); } n.value = ""; s.textContent = "Add"; }; draw();</script></body></html>`);
  const [place, above, broken] = await Promise.all([list("all[at] = value;", true), list("all[at] = value;", false), list("", true)].map((files) => tryPage(files, live)));
  assert.match(place!.log.join("\n"), /Pressed "✎" next to "Eggs", changed "Eggs" to "Cheese" and pressed "Save" -> .*Cheese/);
  assert.match(above!.log.join("\n"), /Pressed "✎" next to "Eggs", changed "Eggs" to "Cheese" and pressed "Save" -> .*Cheese/);
  assert.match(broken!.log.join("\n"), /changed "Eggs" to "Cheese" and pressed "Save" -> (?!.*Cheese)/);
});
test("page check: the choices of a form are tried one after another", { skip, timeout: 60_000 }, async () => {
  const log = (await tryPage(page(`<!doctype html><html><body><form id="f"><input id="n" type="number" placeholder="Amount" required><label><input type="radio" name="kind" value="in" checked> Income</label><label><input type="radio" name="kind" value="out"> Expense</label><button>Add</button></form><ul id="l"></ul><script>
f.onsubmit = (e) => { e.preventDefault(); l.insertAdjacentHTML("beforeend", "<li>" + (f.kind.value === "in" ? "+" : "-") + n.value + "</li>"); f.reset(); };</script></body></html>`), live))!.log.join("\n");
  assert.match(log, /Typed 40, Income and pressed "Add" -> .*\+40/);
  assert.match(log, /Typed 41, Expense and pressed "Add" -> .*-41/);
  assert.match(log, /Typed 42, Income and pressed "Add" -> .*\+42/);
});
test("page check: a quiz is played to its end, its wrong answers again, and opened once more", { skip, timeout: 90_000 }, async () => {
  const quiz = (next: boolean, end: string, first = "ask();") => page(`<!doctype html><html><body><h1>Quiz</h1><div id="a"></div><script>
const all = [1, 2, 3, 4, 5].map((n) => ({ q: n + " + " + n + "?", a: [2 * n, 2 * n + 1, 2 * n + 2], ok: 0 })); let list = all, at = 0, score = 0, wrong = [];
function ask() { const one = list[at]; a.innerHTML = "<p>Best: " + (localStorage.best || 0) + "</p><p>Question " + (at + 1) + " of " + list.length + "</p><h2>" + one.q + "</h2>" + one.a.map((text, i) => "<button class='choice' onclick='say(" + i + ")'>" + text + "</button>").join("") + "<p id='v'></p>"; }
function say(i) { const good = i === list[at].ok; if (good) score++; else wrong.push(list[at]); v.textContent = good ? "Correct!" : "Wrong!"; document.querySelectorAll(".choice").forEach((b) => { b.disabled = true; }); ${next ? 'a.insertAdjacentHTML("beforeend", "<button onclick=go()>Next question</button>");' : "setTimeout(go, 600);"} }
function go() { at++; if (at < list.length) ask(); else { ${end} } }
function done() { localStorage.best = Math.max(localStorage.best || 0, score); a.innerHTML = "<h2>Your score: " + score + " of " + list.length + "</h2><button onclick='again(all)'>New quiz</button><button onclick='again(wrong)'>Try the wrong ones again</button>"; }
function again(some) { list = some; at = score = 0; wrong = []; ask(); }
${first}</script></body></html>`);
  const start = 'a.innerHTML = "<button onclick=ask()>Start quiz</button>";';
  const [withNext, alone, endless, miscounts] = await Promise.all([quiz(true, "done();"), quiz(false, "done();", start), quiz(true, "at = list.length - 1; ask();"), quiz(true, "score++; done();")].map((files) => tryPage(files, live)));
  for (const one of [withNext, alone]) {
    const log = one!.log.join("\n");
    assert.deepEqual(one!.problems, []);
    assert.match(log, /Chose the answer "2" -> .*Correct!/);
    assert.match(log, /Chose the answer "5" -> .*Wrong!/);
    // The first answer is right: chosen at questions 1 and 4 of 5.
    assert.match(log, /Answered all 5 questions, one answer each; the page called 2 right and 3 wrong, and its result fits: 2 of 5 -> .*Your score: 2 of 5/);
    assert.match(log, /Pressed "Try the wrong ones again" -> .*Question 1 of 3/);
    assert.match(log, /Opened the page again after the quiz -> /);
    assert.doesNotMatch(log.split("after the quiz")[1]!, /Pressed "(\d+|Next question)"/, "single answers after a finished quiz say nothing new and confuse the reviewer");
  }
  assert.match(miscounts!.log.join("\n"), /the page called 2 right and 3 wrong, BUT its result says 3 of 5 -> /);
  assert.match(endless!.log.join("\n"), /Answered 40 questions, and the quiz did not end/);
});
test("page check: a button that never stands still is pressed too, a covered one is not", { skip, timeout: 60_000 }, async () => {
  const moving = (extra = "", css = "") => page(`<!doctype html><html><head><style>${css}@keyframes sway{from{margin-left:0}to{margin-left:60px}}#b{animation:sway .4s infinite alternate}#o{position:fixed;inset:0;background:#0003}</style></head><body><button id="b" onclick="n.textContent = 'Hello Ann'">Greet</button><p id="n"></p>${extra}</body></html>`);
  const [free, covered, below] = await Promise.all([moving(), moving('<div id="o"></div>'), moving("", "html{scroll-behavior:smooth}body{padding:900px 0}")].map((files) => tryPage(files, live)));
  assert.match(free!.log.join("\n"), /Pressed "Greet" -> .*Hello Ann/);
  assert.match(below!.log.join("\n"), /Pressed "Greet" -> .*Hello Ann/, "a page that scrolls smoothly is not there yet at once");
  assert.doesNotMatch(covered!.log.join("\n"), /Hello Ann/);
});
test("page check: text that is still fading in is waited for", { skip, timeout: 60_000 }, async () => {
  const log = (await tryPage(page(`<!doctype html><html><head><style>@keyframes in{from{opacity:0}to{opacity:1}}@keyframes star{from{opacity:.4}to{opacity:.9}}.new{animation:in .5s steps(1)}#s{animation:star 2s infinite}</style></head><body><i id="s">*</i><button onclick="n.innerHTML = '<p class=new>Hello Ann</p>'">Greet</button><div id="n"></div></body></html>`), live))!.log;
  assert.match(log.join("\n"), /Pressed "Greet" -> .*Hello Ann/);
});
test("page check: line breaks shown as \\n are a fault, in code and file names they are not", { skip, timeout: 60_000 }, async () => {
  const shows = (html: string) => page(`<!doctype html><html><body><h1>Notes</h1><button onclick="n.hidden = false">Open</button><div id="n" hidden>${html}</div></body></html>`);
  const [broken, code, path] = await Promise.all([shows("Welcome!\\n\\nThis is your notebook.\\n- Milk"), shows("<pre>print('a\\n\\nb')</pre>"), shows("C:\\new\\notes and D:\\New")].map((files) => tryPage(files, live)));
  assert.match(broken!.problems.join(), /shows \\n as text/);
  assert.deepEqual([...code!.problems, ...path!.problems], []);
});
test("page check: a time of day beside a start button is not taken for a timer", { skip }, async () => {
  const seen = await tryPage(page(`<p id="t">Doors open at 10:30</p><button onclick="document.getElementById('t').textContent='Question 1, doors open at 10:30'">Start quiz</button>`), live);
  assert.deepEqual(seen!.problems, []);
  assert.doesNotMatch(seen!.log.join("\n"), /the time/);
});

test("page check: the log tells only what a person could see", { skip }, async () => {
  const seen = await tryPage(page(`<p>plain</p><p style="opacity:0">faded</p><p style="visibility:hidden">unseen</p><div style="backface-visibility:hidden"><b>secret</b></div>`), live);
  assert.match(seen!.log[0]!, /^Opened -> plain \(what is on the turning cards cannot be read here, only their state\)$/);
});

test("page check: a page cannot reach this computer or the internet, and an endless loop is ended", { skip, timeout: 60_000 }, async () => {
  const [nosy, stuck, frozen] = await Promise.all([
    tryPage(page(`<script>window.got = []; for (const u of ["http://127.0.0.1:43119/health", "http://localhost:11434/api/tags", "https://example.com/", "file:///etc/hosts"]) fetch(u).then(() => got.push(u), () => 0);
      try { const s = new WebSocket("ws://127.0.0.1:43119"); s.onmessage = () => got.push("socket"); } catch {}</script>`), live, { probe: "window.got" }),
    tryPage(page(`<button onclick="for(;;);">Start</button>`), live),
    tryPage(page(`<canvas width="300" height="200"></canvas><button>Play</button>`), live),
  ]);
  assert.deepEqual(nosy!.probe, []);
  assert.ok(nosy!.problems.some((item) => item.includes("127.0.0.1:43119")));
  assert.ok(stuck!.problems.some((item) => /never ends/.test(item)));
  assert.match(frozen!.problems[0]!, /picture never changes/);
});

test("model lab: the best score wins, a near tie goes to the faster one, and failures are never chosen", () => {
  const scores = [score("slow", { code: 92, tokensPerSecond: 10 }), score("fast", { code: 89, tokensPerSecond: 50 }), score("weak", { code: 40, plan: 90, tokensPerSecond: 99 }), score("dead", { code: 100, error: "x" })];
  assert.equal(bestModel(scores, "code"), "fast");
  assert.equal(bestModel(scores, "code", ["fast"]), "slow");
  assert.equal(bestModel(scores, "plan"), "weak");
  assert.equal(bestModel(scores, "review"), null);
});
test("model lab: a hair more speed does not beat a better score", () => {
  const measured = [score("qwen", { plan: 100, code: 83, tokensPerSecond: 52.6 }), score("inkling", { plan: 100, code: 88, tokensPerSecond: 51.3 }), score("bolt", { plan: 100, code: 50, tokensPerSecond: 128.8 })];
  for (const scores of [measured, [...measured].reverse()]) {
    assert.equal(bestModel(scores, "code"), "inkling");
    assert.equal(bestModel(scores, "plan"), "bolt");
    assert.equal(bestModel(scores, "plan", ["bolt"]), "qwen", "equal scores: any extra speed decides");
  }
});
test("model lab: a model that sometimes fails loses to one that is steady", () => {
  const wild = averageScore([100, 100, 0].map((code) => score("wild", { code }))), steady = averageScore([88, 88, 88].map((code) => score("steady", { code })));
  assert.deepEqual([wild.code, steady.code, wild.runs], [67, 88, 3]);
  assert.equal(bestModel([wild, steady], "code"), "steady");
});
test("model lab: measures each model, saves, survives one that fails, and stops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bunny-lab-"));
  let slow = false;
  const deps = {
    stateFile: join(dir, "lab.json"), models: async () => [{ name: "good", size: 1 }, { name: "bad", size: 2 }],
    tryPage: async (_files: ReadonlyMap<string, string>, _signal: AbortSignal, { probe }: { probe: string }) => ({ problems: [], log: [], probe: probe === BUILD_PROBE ? { state: 1, moves: 1, falls: 1, catches: 1, loses: 1 } : { moves: 1, hits: 1, shown: 1, wide: 1, particles: 1, gone: 1 } }),
    chat: async ({ model, messages, schema, signal }: Parameters<GoalDeps["chat"]>[0]) => {
      if (slow) await new Promise((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }));
      if (model === "bad") throw new Error("does not load");
      const prompt = messages.at(-1)!.content;
      const text = !schema ? "=== FILE: index.html ===\n<p>x</p>\n=== END FILE ===" : "complete" in (schema as { properties: object }).properties ? JSON.stringify({ reason: "r", complete: !prompt.includes("box.x + 200 * dt);\n  if (keys.left) box.x = Math.max(0, box.x + 200") }) : JSON.stringify({ steps: [1, 2, 3].map(() => ({ title: "t", detail: "levels enemies coins sound high score, all of it here", files: ["index.html"] })) });
      return { text, truncated: false, outputTokens: 10, model: model! };
    },
  };
  try {
    const lab = new ModelLab(deps);
    lab.start(); await lab.wait();
    const [first, second] = lab.snapshot().scores;
    assert.deepEqual([first!.model, first!.plan, first!.code, first!.review], ["good", 100, 100, 100]);
    assert.equal(second!.error, "does not load");
    assert.deepEqual(new ModelLab(deps).snapshot().best, { plan: "good", code: "good", review: "good" });
    slow = true; lab.start("good"); await new Promise((done) => setTimeout(done, 20)); await lab.stop();
    assert.equal(lab.snapshot().running, false);
    assert.equal(lab.snapshot().scores[0]!.code, 100, "a stopped test keeps the old score");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/** A goal with one page. `works` says what the browser would find in index.html. */
const CIRCLES = "thinks and never answers", USED_UP = "thinks until its room for an answer is used up";
async function goal(replies: (prompt: string, model: string | null) => string, works: (html: string) => string[], until: string, used: (html: string) => string[] = () => []) {
  const dir = mkdtempSync(join(tmpdir(), "bunny-goal-page-")), files = new Map<string, string>(), models: string[] = [], rooms: number[] = [];
  const engine = new GoalEngine({
    stateFile: join(dir, "goals.json"), contextTokens: async () => 32_768, retryDelaysMs: [1],
    files: { list: (folder) => [...files].filter(([path]) => path.startsWith(`${folder}/`)).map(([path, text]) => ({ path, size: text.length, updatedAt: 0 })), read: (path) => files.get(path)!, write: (path, content) => void files.set(path, content) },
    tryPage: async (all) => ({ problems: works(all.get("index.html") ?? ""), log: used(all.get("index.html") ?? "") }),
    pickModel: (role, avoid) => (role === "code" ? ["coder", "second"].find((name) => !avoid.includes(name)) ?? null : role),
    chat: async ({ model, messages, schema, maxTokens }) => {
      const prompt = messages.map((item) => item.content).join("\n"), kind = !schema ? "code" : "names" in (schema as { properties: object }).properties ? "names" : "changes" in (schema as { properties: object }).properties ? "changes" : "checks" in (schema as { properties: object }).properties ? "usage" : "complete" in (schema as { properties: object }).properties ? "review" : "plan";
      models.push(`${kind}:${model}`);
      if (kind === "changes") rooms.push(maxTokens);
      const text = /THIS STEP: Check:/.test(prompt) ? "=== NOTES ===\nfine\n=== END NOTES ===" : replies(["code", "usage", "changes", "names"].includes(kind) ? prompt : kind, model);
      return { text: [CIRCLES, USED_UP].includes(text) ? "" : text, truncated: text === USED_UP || text.endsWith("cut off he"), outputTokens: 1, model: model!, looped: text === CIRCLES };
    },
  });
  try {
    const run = engine.start({ goal: "a page" });
    for (let i = 0; i < 500 && engine.get(run.id).status !== until; i++) await new Promise((done) => setTimeout(done, 10));
    assert.equal(run.status, until, run.reason ?? run.activity);
    return { run, models, rooms, html: files.get(`${run.folder}/index.html`)! };
  } finally { await engine.close(); rmSync(dir, { recursive: true, force: true }); }
}
const html = (body: string) => `=== FILE: index.html ===\n<html>${body}</html>\n=== END FILE ===`;
const steps = (...titles: string[]) => titles.map((title) => ({ title, detail: title, files: ["index.html"] }));

test("goal: browser errors go back to the model, and another model is tried after two failures", async () => {
  const { run, models, html: result } = await goal((prompt, model) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] }) : (assert.ok(model === "coder" || /boom \(index\.html line 1/.test(prompt)), html(model === "second" ? "good" : `bad${prompt.length}`)), (text) => (text.includes("good") ? [] : ["boom (index.html line 1: x)"]), "completed");
  assert.deepEqual(models.filter((item) => item.startsWith("code")).slice(0, 3), ["code:coder", "code:coder", "code:second"]);
  assert.ok(models.includes("plan:plan") && models.includes("review:review"));
  assert.equal(run.steps[0]!.state, "done");
  assert.match(result, /good/);
});
test("goal: a step that breaks a working page is undone", async () => {
  const { run, html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Improve it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] }) : html(/THIS STEP: Improve/.test(prompt) ? "bad" : "good"), (text) => (text.includes("good") ? [] : ["boom"]), "completed");
  assert.equal(run.steps[1]!.state, "problem");
  assert.match(run.steps[1]!.note!, /Undone/);
  assert.match(result, /good/);
});
test("goal: a page that never works pauses with the real error instead of using up the time", async () => {
  const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? assert.fail("no opinion is needed about a broken page") : html("bad"), (text) => (text ? ["boom (index.html line 1: x)"] : []), "paused");
  assert.match(run.reason!, /still does not work.*boom/);
  assert.ok(run.modelCalls < 20);
});
const usage = (fine: boolean) => JSON.stringify({ checks: [{ line: 1, expected: "0 left", happened: "0 left", matches: true }, { line: 2, expected: "Milk is listed", happened: "nothing is listed", matches: fine }] });
test("goal: a page that runs without errors but does the wrong thing is repaired", async () => {
  const { run, models, html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /TASK:\nGo through the lines/.test(prompt) ? usage(prompt.includes("shows Milk")) : html(/expected: Milk is listed/.test(prompt) ? "right" : "wrong"), () => [], "completed", (text) => ["Opened -> 0 left", `Typed Milk and pressed "Add" -> ${text.includes("right") ? "shows Milk" : "0 left"}`]);
  assert.match(result, /right/);
  assert.ok(run.steps.some((step) => /^Repair: /.test(step.title) && step.state === "done"));
  assert.equal(models.filter((item) => item === "usage:review").length, 2, "asked again after the repair");
});
test("goal: a repair that finds nothing wrong may leave the page alone", async () => {
  let looks = 0;
  const { run, html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /TASK:\nGo through the lines/.test(prompt) ? usage(++looks > 1) : /THIS STEP: Repair/.test(prompt) ? "=== NOTES ===\nit is right\n=== END NOTES ===" : html("v1"), () => [], "completed", () => ["Opened -> 0 left", "Typed Milk -> Milk"]);
  assert.equal(run.steps.find((step) => /^Repair: /.test(step.title))!.state, "done");
  assert.match(result, /v1/);
});
test("goal: a model that only thinks in circles is not asked the same again", async () => {
  let looks = 0, repairs = 0;
  const review = JSON.stringify({ complete: true, summary: "s", steps: [] }), log = () => ["Opened -> 0 left", "Typed Milk -> Milk"];
  const repaired = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? review
    : /TASK:\nGo through the lines/.test(prompt) ? usage(++looks > 1) : /THIS STEP: Repair/.test(prompt) ? (repairs++, CIRCLES) : html("v1"), () => [], "completed", log);
  assert.equal(repairs, 1);
  assert.equal(repaired.run.steps.find((step) => /^Repair: /.test(step.title))!.state, "done", "it found nothing to correct");
  assert.match(repaired.html, /v1/);
  const built = await goal((prompt, model) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? review : model === "coder" ? CIRCLES : html("second"), () => [], "completed");
  assert.match(built.html, /second/);
  assert.equal(built.models.filter((name) => name === "code:coder").length, 2, "once for the step, once for the final check");
});
const HEROES = (...names: string[]) => `<script>const heroes = [\n${names.map((name) => `  { name: "${name}", team: "x" },\n`).join("")}];</script>`;
test("goal: a fast model that thinks in circles is asked for a list of changes before the slow one is called", async () => {
  const asked: string[] = [], change = (find: string, replace: string) => ({ file: "index.html", find, replace });
  const answers = [
    [change('  { name: "Hulk", team: "x" },', '  { name: "Hulk", team: "green" },'), change("not in the file", "x")], // one does not fit: none is saved
    [change('  { name: "Hulk", team: "x" },', ["Hulk", "Thor", "Loki", "Hela"].map((name) => `  { name: "${name}", team: "x" },`).join("\n"))], // all there already
    [change('  { name: "Hulk", team: "x" },', '  { name: "Hulk", team: "x" },\n  { name: "Wasp", team: "x" },')],
  ];
  const { run, models, html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Add heroes") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /THIS STEP: Build/.test(prompt) ? html(HEROES("Hulk", "Thor", "Loki", "Hela"))
    : /"changes"/.test(prompt) ? (asked.push(prompt), JSON.stringify({ changes: answers[asked.length - 1], notes: "has Wasp" })) : CIRCLES, () => [], "completed");
  assert.deepEqual(models.filter((name) => /^(?:code|changes):/.test(name)), ["code:coder", "code:coder", "changes:coder", "changes:coder", "code:second", "code:coder"], "two tries, then another model, as before; the last is the final check");
  assert.match(asked[1]!, /does not match the file/, "it is told what was wrong");
  assert.doesNotMatch(result, /green|Odin/, "nothing of an answer that does not fit is saved");
  assert.equal(run.steps.find((step) => step.title === "Add heroes")!.state, "problem");
  assert.match(run.steps.find((step) => step.title === "Add heroes")!.note!, /circles/);
  asked.length = 0; answers.splice(0, 1);
  const again = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Add heroes") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /THIS STEP: Build/.test(prompt) ? html(HEROES("Hulk", "Thor", "Loki", "Hela")) : /"changes"/.test(prompt) ? (asked.push(prompt), JSON.stringify({ changes: answers[asked.length - 1], notes: "has Wasp" })) : CIRCLES, () => [], "completed");
  assert.match(asked[1]!, /in the list twice: Thor, Loki, Hela/);
  assert.match(again.html, /Wasp/);
  assert.equal(again.html.match(/Thor/g)!.length, 1);
  assert.ok(!again.models.includes("code:second"), "the slow model was not needed");
  assert.match(again.run.notes, /has Wasp/);
});
test("goal: a list of changes that runs on without end is cut early and asked for once more", async () => {
  let asked = 0;
  const { models, rooms, html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Improve it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /THIS STEP: Build/.test(prompt) ? html("v1") : /"changes"/.test(prompt) ? (++asked === 1 ? '{"changes": [{"file": "index.html", "find": "v1", "replace": "Scout Scout Scout' : JSON.stringify({ changes: [{ file: "index.html", find: "<html>v1</html>", replace: "<html>v2</html>" }], notes: "" })) : CIRCLES, () => [], "completed");
  assert.match(result, /v2/);
  assert.ok(!models.includes("code:second"), "the slow model was not needed");
  assert.deepEqual(rooms, [6_000, 6_000], "a good list is short; the full room only makes a bad one take minutes longer");
});
test("goal: many entries are added in small parts, with names chosen first", async () => {
  const old = Array.from({ length: 10 }, (_, i) => `Old${i}`), fresh = Array.from({ length: 14 }, (_, i) => `New${i}`), asked: string[] = [];
  let rest = "", choices = 0;
  const { run, models, html: result } = await goal((prompt) => {
    if (prompt === "plan") return JSON.stringify({ steps: steps("Build it", "Add 14 more heroes") });
    if (prompt === "review") return JSON.stringify({ complete: true, summary: "s", steps: [] });
    if (/THIS STEP: Build/.test(prompt)) return html(HEROES(...old));
    if (/"names": up to/.test(prompt)) assert.match(prompt, /such as Old0, .*Old9, so/, "examples from the whole list, or all new ones are like its first");
    if (/"names": up to/.test(prompt)) return JSON.stringify({ names: choices++ ? fresh : ["Old1", "old2", "Old3 (from the film)", "The Hero (Old4)", "X", ...fresh.slice(0, 5)] });
    const want = /an entry for each of these \d+ and nothing else: (.+)\./.exec(prompt)?.[1]!.split(", ");
    if (!want) { rest = prompt; return JSON.stringify({ changes: [], notes: "" }); }
    asked.push(want.join());
    if (asked.length === 1) return "no JSON"; // read twice, then put back
    if (asked.length === 2) return "no JSON";
    return JSON.stringify({ changes: [{ file: "index.html", find: "];</script>", replace: `${want.map((name) => `  { name: "${name}", team: "x" },\n`).join("")}];</script>` }], notes: "" });
  }, () => [], "completed");
  assert.deepEqual(asked, [fresh.slice(0, 10).join(), fresh.slice(0, 10).join(), fresh.slice(10).join(), fresh.slice(0, 10).join()], "known names and names of a group are left out, whatever their case, and a part that failed is tried once more");
  for (const name of [...old, ...fresh]) assert.equal(result.split(`"${name}"`).length, 2, name);
  assert.match(rest, /already added for this step: New10, .*New13, New0, .*New9\. /);
  assert.equal(run.steps[1]!.state, "done");
  assert.ok(!models.includes("code:second"));
});
test("goal: a part of a list that breaks the page is taken back, and the others stay", async () => {
  const fresh = Array.from({ length: 20 }, (_, i) => `New${i}`);
  const { run, html: result } = await goal((prompt) => {
    if (prompt === "plan") return JSON.stringify({ steps: steps("Build it", "Add 20 more heroes") });
    if (prompt === "review") return JSON.stringify({ complete: true, summary: "s", steps: [] });
    if (/THIS STEP: Build/.test(prompt)) return html(HEROES(...Array.from({ length: 10 }, (_, i) => `Old${i}`)));
    if (/"names": up to/.test(prompt)) return JSON.stringify({ names: fresh });
    const want = /nothing else: (.+)\./.exec(prompt)?.[1]!.split(", ") ?? [];
    return JSON.stringify({ changes: want.length ? [{ file: "index.html", find: "];</script>", replace: `${want.map((name) => `  { name: "${name}", team: "x" },\n`).join("")}];</script>` }] : [], notes: "" });
  }, (text) => (text.includes('"New3"') ? ["boom"] : []), "completed");
  assert.match(result, /New19/); assert.doesNotMatch(result, /New3"/); assert.match(result, /Old9/);
  assert.equal(run.steps[1]!.state, "done");
});
test("goal: a planned step that only looks again may find nothing to change", async () => {
  const { run, models } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Verify the page shows everything") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /THIS STEP: Build/.test(prompt) ? html("v1") : "=== NOTES ===\nall is there\n=== END NOTES ===", () => [], "completed");
  assert.equal(run.steps[1]!.state, "done");
  assert.equal(models.filter((item) => item === "code:coder").length, 3, "build, look and the check before the end: nothing is asked twice");
  assert.ok(!models.includes("code:second"));
});
test("goal: from an answer that repeats entries the new ones are kept", async () => {
  const { models, html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Add heroes") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /THIS STEP: Build/.test(prompt) ? html(HEROES("Hulk", "Thor", "Loki", "Hela")) : /THIS STEP: Add/.test(prompt) ? html(HEROES("Hulk", "Thor", "Loki", "Hela", "Odin", "Thor", "Loki", "Hela", "Wasp")) : "=== NOTES ===\nfine\n=== END NOTES ===", () => [], "completed");
  assert.deepEqual([...result.matchAll(/name: "(\w+)"/g)].map((match) => match[1]), ["Hulk", "Thor", "Loki", "Hela", "Odin", "Wasp"]);
  assert.equal(models.filter((name) => /^(?:code|changes):/.test(name)).length, 3, "nothing is asked twice");
});
test("goal: notes that are shortened too long are cut, not continued", async () => {
  let asked = 0;
  const names = Array.from({ length: 12 }, (_, i) => `Part ${i}`);
  const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps(...names) }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /Shorten these working notes/.test(prompt) ? (asked++, "game.js: the loop\nplayer.js: the hero\ncut off he") : `${html(String(prompt.length))}\n=== NOTES ===\n${"long note ".repeat(68)}\n=== END NOTES ===`, () => [], "completed");
  assert.equal(asked, 1);
  assert.match(run.notes, /^game\.js: the loop\nplayer\.js: the hero(?!\ncut off)/);
});
test("goal: a step that loses an entry nobody asked to remove is not saved and is told so", async () => {
  const seen: string[] = [];
  const { html: result } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Polish the list") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /THIS STEP: Build/.test(prompt) ? html(HEROES("Hulk", "Thor", "Wasp")) : (seen.push(prompt), html(seen.length === 1 ? HEROES("Hulk", "Wasp") : HEROES("Hulk", "Thor", "Wasp", "Loki"))), () => [], "completed");
  assert.match(seen[1]!, /these entries would be gone: Thor/);
  assert.match(result, /Thor[\s\S]*Loki/);
});
test("goal: a model that used up its answer with thinking is not sent the same again, and the goal goes on", async () => {
  const { run, models, html: result } = await goal((prompt, model) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it", "Improve it", "Finish it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /THIS STEP: Improve/.test(prompt) ? (model === "coder" ? CIRCLES : USED_UP) : html(/THIS STEP: Finish/.test(prompt) ? "finished" : "v1"), () => [], "completed");
  assert.equal(models.filter((name) => name === "code:second").length, 1, "the same request to the same model ends the same way");
  assert.equal(run.steps.find((step) => step.title === "Improve it")!.state, "problem");
  assert.match(run.steps.find((step) => step.title === "Improve it")!.note!, /used up its whole answer thinking/);
  assert.match(result, /finished/);
});
test("goal: notes that no model shortens are cut, which does not stop the goal", async () => {
  const names = Array.from({ length: 10 }, (_, i) => `Part ${i}`);
  const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps(...names) }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
    : /Shorten these/.test(prompt) ? USED_UP : `${html("v1")}\n=== NOTES ===\n${"remember this. ".repeat(60)}\n=== END NOTES ===`, () => [], "completed");
  assert.ok(run.notes.length <= 6_000, `${run.notes.length}`);
  assert.ok(run.steps.every((step) => step.state === "done"));
});
test("goal: an opinion about how the page behaves cannot keep a goal going for ever, nor can an unreadable one stop it", async () => {
  for (const answer of [usage(false), "nonsense"]) {
    let builds = 0;
    const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? JSON.stringify({ complete: true, summary: "s", steps: [] })
      : /TASK:\nGo through the lines/.test(prompt) ? answer : html(`v${++builds}`), () => [], "completed", () => ["Opened -> 0 left", "Typed Milk -> 0 left"]);
    assert.equal(run.steps.filter((step) => /^Repair: /.test(step.title)).length, answer === "nonsense" ? 0 : 2);
  }
});
test("goal: a review that asks for the same again in new words is heard three times, not for ever", async () => {
  const wishes = ["Expand hero dataset", "Expand the dataset toward 'every' hero", "Expand dataset toward 'every' Marvel hero", "Expand dataset to a comprehensive Marvel hero list", "Expand the hero dataset once more"];
  let reviews = 0;
  const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Build it") }) : prompt === "review" ? JSON.stringify({ complete: false, summary: "s", steps: steps(wishes[Math.min(reviews++, 4)]!) }) : html(`v${reviews}`), () => [], "completed");
  assert.deepEqual(run.steps.map((step) => step.title).filter((title) => title.startsWith("Expand")), wishes.slice(0, 3));
  assert.ok(sameAim("Add missing glyphs for new heroes", "Add glyphs for every new hero"));
  for (const [a, b] of [["Add hero detail view", "Expand hero dataset"], ["Fix enemies.js: Remove Duplicate Globals", "Fix index.html: Add Missing Game Loop"], ["Add enemies", "Add enemies with animations"], ["Add sorting and movie-year display", "Add team colors for new teams"]]) assert.ok(!sameAim(a!, b!), `${a} / ${b}`);
});
test("goal: the same suggestions again and again end the run", async () => {
  let reviews = 0;
  const { run } = await goal((prompt) => prompt === "plan" ? JSON.stringify({ steps: steps("Add smooth animations") }) : prompt === "review" ? (reviews++, JSON.stringify({ complete: false, summary: "s", steps: steps("Add the smooth animations", "Final Verification & Cleanup") })) : html("good"), () => [], "completed");
  assert.ok(reviews <= 3);
  assert.ok(!run.steps.some((step) => /Verification/.test(step.title)));
  assert.ok(sameWork("Fix Game Loop & State Synchronization", "Fix game loop and state synchronization"));
  assert.ok(!sameWork("Add enemies", "Add sound"));
});
