import test from "node:test";
import assert from "node:assert/strict";
import { changedWords, tryPage, settled } from "./page-check.server.ts";

// The first half of these tests is in model-lab.test.ts. Each opens real pages one after another, so two files take half the time side by side.
const live = new AbortController().signal;
const page = (body: string) => new Map([["index.html", body]]);
const browser = await tryPage(page("<p>hi</p>"), live, { play: false });
const skip = browser ? false : "no test browser on this computer";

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
test("page check: a vocabulary trainer is practised with the words that were added", { skip, timeout: 90_000 }, async () => {
  const trainer = (options: { compares?: string; hidden?: boolean; alone?: boolean; keeps?: boolean; stuck?: boolean } = {}) => page(`<!doctype html><html><body><h1>Trainer</h1>
    <form id="f"><input id="x" placeholder="Word"><input id="y" placeholder="Translation"><button>Add</button></form>
    ${options.hidden ? '<button id="go">Start practice</button>' : ""}<section id="p" ${options.hidden ? "hidden" : ""}><h2 id="w"></h2><form id="g"><input id="r" placeholder="Your answer"><button>Check</button></form><p id="m"></p><button id="n" hidden>Next word</button></section>
    <p>Known: <b id="k"></b></p><ul id="l"></ul><script>
    const all = ${options.keeps === false ? "[]" : 'JSON.parse(localStorage.all || "[]")'}; let at = -1;
    const show = () => { l.innerHTML = all.map((one) => "<li>" + one.a + " = " + one.b + "</li>").join(""); k.textContent = all.filter((one) => one.good).length + " of " + all.length; localStorage.all = JSON.stringify(all); };
    const ask = () => { at = (at + 1) % all.length; w.textContent = all[at].a; m.textContent = ""; r.value = ""; n.hidden = true; r.disabled = false; };
    f.onsubmit = (e) => { e.preventDefault(); if (!x.value || !y.value) return; all.push({ a: x.value, b: y.value, good: 0 }); x.value = y.value = ""; show(); if (at < 0) ask(); };
    g.onsubmit = (e) => { e.preventDefault(); const one = all[at], right = r.value === ${options.compares ?? "one.b"}; one.good = right && ${!options.stuck} ? 1 : 0; m.textContent = right ? "Correct!" : "Not quite, the correct answer is " + one.b; r.disabled = true; show(); ${options.alone ? "setTimeout(ask, 600);" : "n.hidden = false;"} };
    n.onclick = ask; ${options.hidden ? "go.onclick = () => { p.hidden = false; go.hidden = true; ask(); };" : ""} show(); if (all.length) ask();
  </script></body></html>`);
  const [good, hidden, alone, swapped, blind, forgets, stuck] = (await Promise.all([trainer(), trainer({ hidden: true }), trainer({ alone: true }), trainer({ compares: "one.a" }), trainer({ compares: "r.value" }), trainer({ keeps: false }), trainer({ stuck: true })].map((files) => tryPage(files, live)))).map((result) => result!.log.join("\n"));
  for (const log of [good!, hidden!, alone!]) {
    assert.match(log, /Typed Milk, Milch and pressed "Add" -> .*Milk = Milch/, "two different words, and nothing in the box for answers");
    assert.match(log, /Asked for "(\w+)", typed "\w+", which was saved with it, and pressed "Check" \(one right answer [^)]*\) -> .*Correct!/);
    assert.match(log, /Asked for "\w+", typed "zzz", which is wrong, and pressed "Check" -> .*Not quite/);
    assert.match(log, /Answered \d+ more, all as saved\. Asked for, in this order: (Milk|Bread|Eggs)(, (Milk|Bread|Eggs))+ -> .*Known: 3 of 3/);
    assert.match(log, /Opened the page again after practising -> .*Known: 3 of 3/);
    assert.doesNotMatch(log, /BUT/);
  }
  assert.match(swapped!, /which was saved with it, and pressed "Check", BUT the page called it wrong -> /);
  assert.match(blind!, /which is wrong, and pressed "Check", BUT the page called it right -> /);
  assert.match(forgets!, /Opened the page again after practising -> .*Known: 0 of 0/);
  assert.match(stuck!, /Asked for, in this order: [\w, ]+, BUT no number on the page has changed since before the first answer -> /);
});
test("page check: adding an entry leaves the fields of the others alone, and those are changed on their own", { skip, timeout: 60_000 }, async () => {
  const habits = (saves: string) => page(`<!doctype html><html><body><form id="f"><input id="n" required><input id="g" type="number" min="1" max="7" value="5"><button>Add</button></form><div id="l"></div><script>
    const all = []; const show = () => { l.innerHTML = ""; for (const one of all) { const row = document.createElement("div"); row.innerHTML = "<p>" + one.n + ": " + one.done + " of " + one.goal + "</p><button class=day><span style='display:block'>Fri</span><span style='display:block'>25</span></button><input type=number min=1 max=7 aria-label='Weekly target'>";
      const [day, goal] = [row.querySelector("button"), row.querySelector("input")]; goal.value = one.goal; goal.onchange = () => { ${saves} show(); }; day.onclick = () => { one.done = one.done ? 0 : 1; show(); }; l.append(row); } };
    f.onsubmit = (e) => { e.preventDefault(); all.push({ n: n.value, goal: +g.value, done: 0 }); n.value = ""; show(); };
  </script></body></html>`);
  const [good, dead] = await Promise.all([tryPage(habits("one.goal = +goal.value;"), live), tryPage(habits(""), live)]);
  assert.match(good!.log.join("\n"), /Typed Bread, 7 and pressed "Add" -> .*\n.*Typed Eggs, 7 and pressed "Add" -> .*Bread: 0 of 7.*Eggs: 0 of 7/);
  assert.match(good!.log.join("\n"), /Changed "Weekly target" from 7 to 6 -> .*Bread: 0 of 6.*Eggs: 0 of 7/);
  assert.match(dead!.log.join("\n"), /Changed "Weekly target" from 7 to 6 -> .*Bread: 0 of 7/);
  assert.match(good!.log.join("\n"), /Pressed "Fri 25"/);
  for (const line of good!.log) assert.doesNotMatch(line, /\n/, "one line for one action, or the reader counts wrongly");
});
test("page check: in a row of days three are ticked and the middle one is taken back", { skip, timeout: 60_000 }, async () => {
  const days = (kind: "box" | "button", streak: string) => page(`<!doctype html><html><body><h1>Habits</h1><div id="l"></div><p id="s"></p><p id="b"></p><button onclick="m.textContent = 'A whole month'">Month</button><p id="m"></p><script>
    const on = [0, 0, 0, 0, 0, 0, 0], names = ["Sat 19", "Sun 20", "Mon 21", "Tue 22", "Wed 23", "Thu 24", "Fri 25"];
    const run = () => { let n = 0; for (let i = 6; i >= 0 && on[i]; i--) n++; return n; };
    const show = () => { l.innerHTML = ""; names.forEach((name, i) => { const flip = () => { on[i] = on[i] ? 0 : 1; show(); };
      if (${kind === "box"}) { const label = document.createElement("label"), box = document.createElement("input"); box.type = "checkbox"; box.checked = !!on[i]; box.onchange = flip; label.append(name, box); l.append(label); }
      else { const button = document.createElement("button"); button.className = "day" + (on[i] ? " on" : ""); button.textContent = name; button.onclick = flip; l.append(button); } });
      s.textContent = "Streak: " + (${streak}) + " days"; best = Math.max(best, run()); b.textContent = "Longest streak: " + best + " days"; }; let best = 0; show();
  </script></body></html>`);
  const tabs = page(`<!doctype html><html><body><div>${["Mon", "Tue", "Wed", "Thu", "Fri"].map((day) => `<button class="tab" onclick="document.querySelectorAll('.tab').forEach((one) => one.classList.toggle('on', one === this)); p.textContent = 'Lessons on ${day}'">${day}</button>`).join("")}</div><p id="p"></p></body></html>`);
  const [boxes, buttons, wrong, other] = (await Promise.all([days("box", "run()"), days("button", "run()"), days("button", "on.filter(Boolean).length"), tabs].map((files) => tryPage(files, live)))).map((result) => result!.log.join("\n"));
  for (const log of [boxes!, buttons!]) {
    assert.match(log, /Ticked the last 3 of 7 in a row: "Fri 25", "Thu 24" and "Wed 23" -> .*Streak: 3 days/);
    assert.match(log, /Took back "Thu 24", so that there is a gap between "Fri 25" and "Wed 23" -> .*Streak: 1 days/);
  }
  assert.match(wrong!, /Took back "Thu 24", .*, BUT the page still says a streak of 2, though no two ticked days follow each other -> .*Streak: 2 days/);
  for (const log of [boxes!, buttons!]) assert.match(log, /Pressed "Month"/, "no weekday, though it begins like one");
  for (const log of [boxes!, buttons!]) assert.doesNotMatch(log, /BUT|Pressed "?(Sat|Sun|Mon|Tue|Wed|Thu|Fri)\b|Pressed the checkbox/, "the longest streak may stay, and the days have been seen enough");
  const alone = await tryPage(page(`<!doctype html><html><body><label><input type="checkbox" onchange="p.textContent = 'Dark'"> Dark page</label><p id="p">Light</p></body></html>`), live);
  assert.match(alone!.log.join("\n"), /Pressed the checkbox.* -> .*Dark/, "a box is told about on a page without a form as well");
  assert.doesNotMatch(other!, /Ticked the last|Took back/, "tabs are not ticked: only one of them is on");
});
test("page check: a second form is filled in too, once the first has given it something to choose from", { skip, timeout: 60_000 }, async () => {
  const costs = (options: { ticked?: boolean; dead?: boolean; sections?: boolean } = {}) => { const body = `<!doctype html><html><body><form id="f"><input id="n" required><button>Add</button></form>
    <form id="g"><input id="d" placeholder="What for" required><input id="a" type="number" placeholder="Amount" min="0.01" step="0.01" required><select id="w" required></select><div id="t"></div><button>Add expense</button></form><ul id="l"></ul><p id="s"></p><script>
    const people = JSON.parse(localStorage.people || "[]"), costs = [];
    const show = () => { localStorage.people = JSON.stringify(people); w.innerHTML = people.map((one) => "<option>" + one + "</option>").join(""); t.innerHTML = people.map((one) => "<label><input type=checkbox ${options.ticked === false ? "" : "checked"} value=" + one + "> " + one + "</label>").join("");
      l.innerHTML = costs.map((one) => "<li>" + one.d + " " + one.a + " paid by " + one.w + " for " + one.t.join("+") + "</li>").join("");
      s.textContent = people.map((one) => one + ": " + costs.reduce((sum, cost) => sum + (cost.w === one ? cost.a : 0) - (cost.t.includes(one) ? cost.a / cost.t.length : 0), 0).toFixed(2)).join(", "); };
    f.onsubmit = (e) => { e.preventDefault(); people.push(n.value); n.value = ""; show(); };
    g.onsubmit = (e) => { e.preventDefault(); const all = [...t.querySelectorAll("input:checked")].map((one) => one.value); if (!all.length || ${Boolean(options.dead)}) return; costs.push({ d: d.value, a: +a.value, w: w.value, t: all }); d.value = a.value = ""; show(); }; show();
  </script></body></html>`;
    // The same without a form: fields and a button in a section each, as models like to write it.
    return page(!options.sections ? body : body.replace('<form id="f">', '<section id="f">').replace("<button>Add</button></form>", "<button onclick='if (n.value) f.onsubmit(event)'>Add</button></section>").replace('<form id="g">', '<section id="g">').replace("<button>Add expense</button></form>", "<button onclick='if (d.value && +a.value) g.onsubmit(event)'>Add expense</button><ul><li>Costs so far:</li></ul></section>"));
  };
  const [good, open, sections, dead] = await Promise.all([costs(), costs({ ticked: false }), costs({ sections: true }), costs({ dead: true })].map((files) => tryPage(files, live)));
  for (const result of [good!, open!, sections!]) {
    const log = result.log.join("\n");
    assert.deepEqual(result.problems, []);
    assert.match(log, /Typed Bread and pressed "Add" -> /, "a list of the other form is not named here");
    assert.match(log, /Typed Dinner, 15, Milk, ticked Milk, Bread and Eggs and pressed "Add expense" -> .*Dinner 15 paid by Milk for Milk\+Bread\+Eggs.*Milk: 10\.00, Bread: -5\.00, Eggs: -5\.00/);
    assert.match(log, /Typed Taxi, 16, Bread, ticked Milk and Bread and pressed "Add expense" -> .*Taxi 16 paid by Bread for Milk\+Bread(?!\+)/, "one is left out");
    assert.doesNotMatch(log, /Changed "Amount"/, "it belongs to a form that is sent as a whole");
    assert.doesNotMatch(log, /from a list|Pressed "(Milk|Bread|Eggs)"/, "what was chosen with the form is not tried once more without it, where it rightly changes nothing");
  }
  assert.deepEqual(dead!.problems, ['Filling in the fields and pressing "Add expense" changes nothing on the page.']);
});
test("page check: who gets back how much is worked out, and said outright when the page shows something else", { skip, timeout: 60_000 }, async () => {
  // As a model wrote it: no form, and the boxes of who takes part stand after the button. Their values are ids.
  const costs = (share = "cost.a / cost.t.length", balances = true) => page(`<!doctype html><html><body><div><h2>People</h2><input id="n" placeholder="Name"><button id="p">Add person</button></div>
    <div><h2>Add expense</h2><input id="d" placeholder="Description"><input id="a" type="number" min="0.01" step="0.01"><select id="w"></select><button id="e">Add expense</button><div>Split between: <span id="t"></span></div></div><div id="l"></div><div id="s"></div><script>
    const people = JSON.parse(localStorage.people || "[]"), costs = JSON.parse(localStorage.costs || "[]"), name = (id) => people.find((one) => one.id === id).name;
    const show = () => { localStorage.people = JSON.stringify(people); localStorage.costs = JSON.stringify(costs); w.innerHTML = people.map((one) => "<option value=" + one.id + ">" + one.name + "</option>").join("");
      t.innerHTML = people.map((one, i) => "<label><input type=checkbox value=" + one.id + (i ? "" : " checked") + "> " + one.name + "</label>").join("");
      l.innerHTML = costs.map((cost) => "<p>" + cost.d + " $" + cost.a.toFixed(2) + " paid by " + name(cost.w) + "</p>").join("");
      if (${balances}) s.innerHTML = people.map((one) => { const sum = costs.reduce((all, cost) => all + (cost.w === one.id ? cost.a : 0) - (cost.t.includes(one.id) ? ${share} : 0), 0); return "<p>" + one.name + (sum < 0 ? " owes $" : " gets back $") + Math.abs(sum).toFixed(2) + "</p>"; }).join(""); };
    p.onclick = () => { if (n.value) people.push({ id: "x" + people.length + "q7", name: n.value }); n.value = ""; show(); };
    e.onclick = () => { const all = [...t.querySelectorAll("input:checked")].map((one) => one.value); if (!d.value || !+a.value || !all.length) return; costs.push({ d: d.value, a: +a.value, w: w.value, t: all }); d.value = a.value = ""; show(); };
    show();</script></body></html>`);
  const [good, wrong, silent] = (await Promise.all([costs(), costs("cost.a / people.length"), costs(undefined, false)].map((files) => tryPage(files, live)))).map((result) => result!.log.join("\n"));
  for (const log of [good!, wrong!, silent!]) {
    assert.match(log, /Typed Dinner, 15, Milk, ticked Milk, Bread and Eggs and pressed "Add expense"/, "boxes named like the list belong to the form, wherever they stand");
    assert.match(log, /Typed Taxi, 16, Bread, ticked Milk and Bread and pressed "Add expense"/);
    assert.doesNotMatch(log, /x\dq7/, "a box is called what stands next to it, not its id");
  }
  assert.match(good!, /Typed Dinner.*\[worked out from what was entered: Milk gets back 10\.00, Bread owes 5\.00, Eggs owes 5\.00; the page shows that\]/);
  assert.match(good!, /Typed Taxi.*\[worked out from what was entered: Milk gets back 2\.00, Bread gets back 3\.00, Eggs owes 5\.00; the page shows that\]/);
  assert.doesNotMatch(good!, /BUT/);
  assert.match(wrong!, /Typed Taxi.*\[worked out from what was entered: Milk gets back 2\.00, Bread gets back 3\.00, Eggs owes 5\.00, BUT the page shows no 2\.00 and no 3\.00; it shows 4\.67 and 5\.67\]/);
  assert.doesNotMatch(silent!, /worked out|BUT/, "a page that shows no balances yet is not blamed");
});
test("page check: a field with an example is filled in like it, and an entry is opened and its number doubled", { skip, timeout: 60_000 }, async () => {
  // As a model wrote it: lines it cannot read are dropped without a word, and a recipe opens when its card is clicked.
  const recipes = (field: string, again = "one.n * k / one.k", opener = "") => page(`<!doctype html><html><body><form id="f"><input id="n" placeholder="Name" required><label>Servings <input id="k" type="number" min="1" required></label>${field}<button>Add recipe</button></form><div id="l"></div>
    <section id="o" hidden><h2 id="h"></h2><label>Servings <input id="s" type="number" min="1"></label><ul id="u"></ul><button id="c">Close</button></section><button id="g">Shopping list</button><ol id="b"></ol><script>
    let all = JSON.parse(localStorage.all || "[]"), open = null; const read = (text) => text.split("\\n").map((line) => /^([\\d.]+) (\\S+) (.+)$/.exec(line.trim())).filter(Boolean).map((m) => ({ n: +m[1], unit: m[2], what: m[3] }));
    const show = () => { localStorage.all = JSON.stringify(all); l.innerHTML = ""; for (const one of all) { const card = document.createElement("div"); card.innerHTML = ${JSON.stringify(opener)} ? ${JSON.stringify(opener)}.replace("NAME", one.name) : "<h3>" + one.name + "</h3><p>" + one.k + " servings</p>"; const hand = card.querySelector("button") || card; hand.style.cursor = "pointer"; hand.onclick = () => { open = one; s.value = one.k; h.textContent = one.name; o.hidden = false; detail(one.k); }; l.append(card); } };
    const detail = (k) => { const at = open; u.innerHTML = at.list.map((it) => { const one = { n: it.n, k: at.k }; return "<li>" + (${again}) + " " + it.unit + " " + it.what + "</li>"; }).join(""); };
    s.onchange = () => detail(+s.value); c.onclick = () => { o.hidden = true; }; f.onsubmit = (e) => { e.preventDefault(); all.push({ name: n.value, k: +k.value, list: read(t.value) }); f.reset(); show(); };
    g.onclick = () => { const sum = {}; for (const one of all) for (const it of one.list) sum[it.unit + " " + it.what] = (sum[it.unit + " " + it.what] || 0) + it.n; b.innerHTML = Object.entries(sum).map(([key, n]) => "<li>" + n + " " + key + "</li>").join(""); }; show();
  </script></body></html>`);
  const plain = '<textarea id="t" placeholder="2 cups flour&#10;1 tsp salt" required></textarea>';
  const [example, words, stuck, button, beside] = (await Promise.all([recipes('<textarea id="t" placeholder="2 cups flour&#10;1 tsp salt" required></textarea>'), recipes('<label>Ingredients (one per line: amount unit name) <textarea id="t" required></textarea></label>'), recipes('<textarea id="t" placeholder="e.g. 2 cups flour&#10;1 tsp salt" required></textarea>', "one.n"), recipes(plain, undefined, "<button>NAME (15 servings)</button>"), recipes(plain, undefined, "<li><b>NAME</b> <button>View</button></li>")].map((files) => tryPage(files, live)))).map((result) => result!.log.join("\n"));
  assert.match(example!, /Typed Milk, 15, 2 cups flour \/ 1 tsp salt and pressed "Add recipe"/);
  assert.match(example!, /Pressed "Shopping list" -> .*6 cups flour 3 tsp salt/, "the same things in several entries can be seen added up");
  assert.match(example!, /Clicked "Milk" -> .*2 cups flour 1 tsp salt/);
  assert.match(example!, /Changed "Servings" from 15 to 30, twice as much -> .*4 cups flour 2 tsp salt/);
  assert.match(words!, /Typed Milk, 15, 200 g flour \/ 3 g salt and pressed "Add recipe"/);
  assert.match(words!, /Changed "Servings" from 15 to 30, twice as much -> .*400 g flour 6 g salt/);
  assert.match(stuck!, /Changed "Servings" from 15 to 30, twice as much -> .*2 cups flour 1 tsp salt/);
  assert.match(button!, /Pressed "Milk \(15 servings\)" -> .*\nChanged "Servings" from 15 to 30, twice as much -> .*4 cups flour 2 tsp salt/, "an entry may be a button itself");
  assert.match(beside!, /Pressed "View" next to "Milk" -> .*\nChanged "Servings" from 15 to 30, twice as much -> .*4 cups flour 2 tsp salt/, "or have one beside it");
});
test("page check: a box is called by its label, not by the id it carries", { skip, timeout: 60_000 }, async () => {
  const { log } = (await tryPage(page(`<!doctype html><html><body><label><input id="b" type="checkbox" value="x9q7"> Spicy</label><p id="r">mild</p><script>b.onchange = () => { r.textContent = b.checked ? "hot" : "mild"; };</script></body></html>`), live))!;
  assert.match(log.join("\n"), /Pressed "Spicy" -> .*hot/);
  assert.doesNotMatch(log.join("\n"), /x9q7/);
});
test("page check: a split is only called wrong when the page itself contradicts it", () => {
  const people = ["Ann", "Ben", "Cem"], costs = [{ what: "Dinner", amount: 15, by: "Ann", among: people, people }, { what: "Taxi", amount: 16, by: "Ben", among: ["Ann", "Ben"], people }];
  const list = "Dinner $15.00 Taxi $16.00 ";
  assert.match(settled(costs, `${list}Ann +$2.00 Ben +$3.00 Cem -$5.00`), /the page shows that$/);
  assert.match(settled(costs, "Dinner 15,00 € Taxi 16,00 € Ann bekommt 2,00 € Ben bekommt 3,00 € Cem zahlt 5,00 €"), /the page shows that$/);
  assert.equal(settled(costs, `${list}Cem pays Ann $2.00 Cem pays Ben $3.00`), "", "who pays whom, without the sum of each");
  assert.equal(settled(costs, `${list}Ben owes Ann $5.00 Cem owes Ann $5.00 Ann owes Ben $8.00`), "", "shares that were not set off against each other yet");
  assert.equal(settled(costs, `${list}3 people, 2 payments`), "", "counting is not money");
  assert.equal(settled(costs, "Dinner $15.00 Ann +$10.00 Ben -$5.00 Cem -$5.00"), "", "the page did not take the second one, so the sum here does not hold");
  assert.match(settled(costs, `${list}Ann +$4.67 Ben +$5.67 Cem -$5.00`), /BUT the page shows no 2\.00 and no 3\.00; it shows 4\.67 and 5\.67$/);
  assert.match(settled(costs, `${list}Ann -$13.00 Ben -$8.00 Cem -$5.00`), /BUT the page shows no 2\.00 and no 3\.00; it shows 13\.00$/, "what was paid is not counted");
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
