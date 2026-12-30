import test from "node:test";
import assert from "node:assert/strict";
import { settled, tryPage } from "./page-check.server.ts";

// Pages one types something into. Apart from page-check.test.ts, so that neither file takes too long.
const live = new AbortController().signal;
const page = (body: string) => new Map([["index.html", body]]);
const browser = await tryPage(page("<p>hi</p>"), live, { play: false });
const skip = browser ? false : "no test browser on this computer";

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
test("page check: numbers are typed as the page suggests them, and what is reached stays below what is possible", { skip, timeout: 60_000 }, async () => {
  const grades = (fields: string) => page(`<!doctype html><html><body><form id="f"><input id="t" placeholder="Title">${fields}<button>Add</button></form><ul id="l"></ul><script>
    f.onsubmit = (e) => { e.preventDefault(); const [a, b, c] = [...document.querySelectorAll("[type=number]")].map((item) => +item.value); l.innerHTML += "<li>" + t.value + " " + a + " of " + b + " counts " + c + "</li>"; };</script></body></html>`);
  const typed = async (fields: string) => { const result = await tryPage(grades(fields), live); assert.deepEqual(result!.problems, []); return [...result!.log.join("\n").matchAll(/Typed \w+, ([\d., ]+) and pressed "Add"/g)].map((match) => match[1]); };
  const [shown, named, plain] = await Promise.all([
    typed('<input type="number" step="any" placeholder="e.g. 8"><input type="number" step="any" placeholder="e.g. 10"><input type="number" placeholder="0">'),
    typed('<label>Weight <input type="number"></label><label>Points reached <input type="number"></label><label>Points possible <input type="number"></label>'),
    typed('<label>Price <input type="number"></label><label>Pieces <input type="number"></label><label>Days <input type="number"></label>'),
  ]);
  assert.deepEqual(shown!.slice(0, 2), ["8, 10, 40", "9, 11, 41"]);
  for (const line of named!) { const [, reached, possible] = line!.split(", ").map(Number); assert.ok(reached! < possible!, line); }
  assert.ok(named!.length >= 2);
  assert.deepEqual(plain!.slice(0, 2), ["15, 3, 40", "16, 4, 41"], "otherwise as before");
});
test("page check: a form with two dates is tried with dates that overlap, that follow each other and that are swapped", { skip, timeout: 60_000 }, async () => {
  const stay = (taken: string, order = "to.value <= from.value") => page(`<!doctype html><html><body><form id="f"><select id="r"><option value="60">Garden</option><option value="85">Lake</option></select><label>Arrival <input id="from" type="date" required></label><label>Departure <input id="to" type="date" required></label><input id="n" placeholder="Guest" required><p id="s"></p><button>Book</button><p id="m"></p></form><ul id="l"></ul><script>
    const all = JSON.parse(localStorage.all || "[]"), nights = (a, b) => Math.round((new Date(b) - new Date(a)) / 864e5), show = () => { localStorage.all = JSON.stringify(all); l.innerHTML = all.map((one) => "<li>" + one.n + " " + one.r + " " + one.a + " to " + one.b + "</li>").join(""); };
    f.oninput = () => { const count = nights(from.value, to.value); s.textContent = count > 0 ? count + " nights cost $" + count * r.value : ""; };
    f.onsubmit = (e) => { e.preventDefault(); const mine = all.filter((one) => one.r === r.value); if (${order}) { m.textContent = "Leave after you arrive."; return; } if (mine.some((one) => ${taken})) { m.textContent = "Taken on one of these nights."; return; }
      m.textContent = ""; all.push({ n: n.value, r: r.value, a: from.value, b: to.value }); s.textContent = n.value = from.value = to.value = ""; show(); }; show();
  </script></body></html>`);
  const [good, never, always, swapped] = (await Promise.all([stay("from.value < one.b && to.value > one.a"), stay("false"), stay("from.value <= one.b && to.value >= one.a"), stay("from.value < one.b && to.value > one.a", "false")].map((files) => tryPage(files, live)))).map((result) => { assert.deepEqual(result!.problems, []); return result!.log.join("\n"); });
  const overlap = /Typed [\d-]+ to [\d-]+, Tea, Garden, the same choice as in the first entry for days that overlap with it, and pressed "Book" -> /.source, after = /Typed [\d-]+ to [\d-]+, Rice, Garden, the same choice as in the first entry from the day on that one ends, and pressed "Book" -> /.source, back = /Typed [\d-]+ to [\d-]+, Soup, Garden, the second date before the first, and pressed "Book" -> /.source;
  const no = (name: string) => `.*\\["${name}" is not on the page\\]`, yes = (name: string) => `.*\\["${name}" is on the page now\\]`;
  assert.match(good!, /Typed .*Milk, Garden and pressed "Book" -> .*\[before that the page said: 2 nights cost \$120\]/, "what is worked out before sending is seen as well");
  assert.match(good!, new RegExp(overlap + ".*Taken on one of these nights" + no("Tea")));
  assert.match(good!, new RegExp(after + yes("Rice")));
  assert.match(good!, new RegExp(back + ".*Leave after you arrive" + no("Soup")));
  assert.match(never!, new RegExp(overlap + yes("Tea")));
  assert.match(always!, new RegExp(after + no("Rice")));
  assert.match(swapped!, new RegExp(back + yes("Soup")));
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

test("a plain grade table must show the actual percentage, not just a plausible initial label", { skip, timeout: 60_000 }, async () => {
  const grades = (average: number, extra = "") => page(`<h1>Grades</h1><table><tr><th>Name</th><th>Score / 10</th></tr>
    <tr><td>Ada</td><td><input type=number min=0 max=10 value=8></td></tr>
    <tr><td>Ben</td><td><input type=number min=0 max=10 value=6></td></tr></table>
    <p>${extra}Average: <span>70%</span></p><script>document.querySelector("span").textContent="${average}%"</script>`);
  for (const bad of [700, 0]) {
    const result = await tryPage(grades(bad), live);
    assert.match(result!.problems.join(" "), /expected 70%/);
  }
  const unlabeled = grades(700);
  unlabeled.set("index.html", unlabeled.get("index.html")!.replace("Average: <span>", '<span id="average">'));
  assert.match((await tryPage(unlabeled, live))!.problems.join(" "), /expected 70%/);
  for (const good of [grades(70), grades(65,"Weighted ")]) assert.deepEqual((await tryPage(good, live))!.problems, []);
});

test("a live grade average must change on input and survive a requested reload", { skip, timeout: 60_000 }, async () => {
  const goal = "Give each grade a score out of 10. Recalculate on input and persist edits across reloads.";
  const table = (update: string, restore = "") => page(`<h1>Grades</h1><table>
    <tr><td>Ada</td><td><input type=number id=a value=8></td></tr>
    <tr><td>Ben</td><td><input type=number id=b value=6></td></tr></table>
    <output id=average>70%</output><script>
    function draw(){average.innerText=(Number(a.value)+Number(b.value))*5+"%"}
    b.value=localStorage.second||6; b.oninput=()=>{localStorage.second=b.value; draw()};
    a.oninput=()=>{${update}}; ${restore}
    </script>`);
  const saved = "localStorage.score=a.value; draw()";
  const run = async (files: Map<string, string>) => (await tryPage(files, live, { goal }))!.problems;
  assert.match((await run(table(""))).join(" "), /after editing.*expected 80%/i);
  assert.match((await run(table(saved))).join(" "), /after reload/i);
  assert.deepEqual(await run(table(saved, "a.value=localStorage.score||8; draw()")), []);
  assert.deepEqual((await tryPage(table(""), live, { goal: "Show a read-only grade report out of 10" }))!.problems, []);
});

test("live grades probe both rows and tell the repair which input failed", {skip, timeout:60000}, async () => {
  const goal = "Recalculate the average of the scores out of 10 on input and persist edits across reloads.";
  const run = async (second: string) => (await tryPage(page(`<h1>Grades</h1><table>
    <tr><td>Lee</td><td><input type=number id=a value=7></td></tr>
    <tr><td>Jo</td><td><input type=number id=b value=5></td></tr></table>
    <output id=average>60%</output><script>
    function draw(){average.innerText=(Number(a.value)+Number(b.value))*5+"%"}
    a.value=localStorage.a||7; b.value=localStorage.b||5; draw();
    a.oninput=()=>{localStorage.a=a.value; draw()};
    b.oninput=()=>{${second}};
    </script>`),live,{goal,offline:true}))!.problems;
  const stale = (await run("")).join(" ");
  assert.match(stale, /second score.*expected 100%/i);
  assert.match(stale, /input event/i);
  assert.match((await run("draw()")).join(" "), /reload.*second/i);
  assert.deepEqual(await run("localStorage.b=b.value;draw()"),[]);
});
