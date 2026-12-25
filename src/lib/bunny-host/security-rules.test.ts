import test from "node:test";
import assert from "node:assert/strict";
import { guardOf, maskSecrets, scanFiles, secretsIn, stillThere } from "./security-rules.ts";

// Made up and joined here, so that no scanner takes this file for a leak.
const GITHUB = "ghp_" + "a1B2".repeat(9), AWS = "AKIA" + "Z7Q2M4X8K1P5R3T6", STRIPE = "sk_live_" + "9fK2".repeat(6);
const scan = (name: string, text: string) => scanFiles(new Map([[name, text]]));

/** rule, file, a weak version, versions that are fine */
const SAMPLES: [string, string, string, string[]][] = [
  ["secret", "a.js", `const k = "${GITHUB}";`, ["const k = process.env.TOKEN;", 'const password = "";', 'const password = "your-password-here";', 'label.token = "Enter your token";', 'const tokenName = "x-session-token";']],
  ["secret", "b.py", 'DB_PASSWORD = "Tr0ub4dor&3x"', ['DB_PASSWORD = os.environ["DB_PASSWORD"]', 'password = "changeme"', 'password = "<password>"']],
  ["secret", "key.pem", "-----BEGIN RSA PRIVATE KEY-----\nabc", ["-----BEGIN PUBLIC KEY-----\nabc"]],
  ["login-in-page", "login.js", 'button.onclick = () => { if (password.value === "opensesame") location.href = "admin.html"; };', ['if (password.value === "") show("Enter a password");', "if (password.value === again.value) save();", 'const r = await fetch("/login", { method: "POST", body: password.value });']],
  ["path-from-input", "server.js", 'app.get("/f", (req, res) => res.sendFile(path.join(root, req.query.name)));', ['app.get("/f", (req, res) => res.sendFile(path.join(root, "a.txt")));', "const name = path.basename(req.query.name); res.sendFile(path.join(root, path.basename(req.query.name)));"]],
  ["command-from-input", "server.js", "exec(`ping ${req.query.host}`);", ['execFile("ping", [req.query.host]);', "const m = /a/.exec(req.query.host);", 'exec("ls");']],
  ["sql-from-input", "server.js", 'db.query("SELECT * FROM users WHERE id = " + req.params.id);', ['db.query("SELECT * FROM users WHERE id = ?", [req.params.id]);', 'db.query("SELECT 1");']],
  ["eval-from-input", "app.js", "eval(location.hash.slice(1));", ["// never eval(location.hash)", "JSON.parse(location.hash.slice(1));", 'eval("1 + 1");']],
  ["loose-version", "package.json", '{\n "dependencies": {\n  "left": "*"\n }\n}', ['{\n "dependencies": {}\n}', '{ "name": "latest", "version": "1.0.0" }']],
  ["outside-script", "index.html", '<script src="https://cdn.example.com/a.js"></script>', ['<script src="https://cdn.example.com/a.js" integrity="sha384-abc" crossorigin></script>', '<script src="a.js"></script>', '<a href="https://example.com">x</a>']],
  ["tls-off", "api.js", "const agent = new https.Agent({ rejectUnauthorized: false });", ["const agent = new https.Agent({ rejectUnauthorized: true });"]],
  ["open-cors", "server.js", 'app.use(cors({ origin: "*", credentials: true }));', ['app.use(cors({ origin: "*" }));', 'app.use(cors({ origin: "https://my.site", credentials: true }));']],
];
for (const [rule, name, weak, fine] of SAMPLES) test(`rule ${rule} in ${name}: caught when weak, silent when fine`, () => {
  const lock: [string, string] = ["package-lock.json", "{}"]; // the missing lock file has its own test
  assert.deepEqual(scanFiles(new Map([[name, weak], lock])).map((hit) => hit.rule), [rule]);
  for (const text of fine) assert.deepEqual(scanFiles(new Map([[name, text], lock])).map((hit) => `${hit.rule}: ${hit.quote}`), [], text);
});

test("rule no-lock-file: only when there are packages and no lock file", () => {
  const pkg = '{\n "dependencies": { "left": "1.0.0" }\n}';
  assert.deepEqual(scan("package.json", pkg).map((hit) => [hit.rule, hit.line, hit.fixable]), [["no-lock-file", 2, false]]);
  assert.deepEqual(scanFiles(new Map([["package.json", pkg], ["yarn.lock", ""]])), []);
  assert.deepEqual(scan("package.json", "{ broken"), []);
});

test("made-up keys in tests and samples are no findings, a real-looking one is", () => {
  assert.deepEqual(scan("a.test.ts", 'save({ apiKey: "FIXTURE-k3y-value" }); process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";'), []);
  assert.deepEqual(scan("a.js", 'const header = "-----BEGIN RSA PRIVATE KEY-----";'), [], "only the words, no key");
  assert.deepEqual(scan("a.js", `const k = "${"AKIA" + "ABCDEFGHIJKLMNOP"}";`), []);
  assert.deepEqual(scan("a.js", `const k = "${"ghp_" + "a".repeat(36)}";`), []);
  assert.deepEqual(scan("a.test.ts", `const k = "${GITHUB}";`).map((hit) => hit.rule), ["secret"]);
  assert.deepEqual(scan("a.js", `const k = "-----BEGIN PRIVATE KEY-----\\n${"MIIEvQ1b".repeat(6)}";`).map((hit) => hit.rule), ["secret"]);
});

test("a lock file that was too large to copy still counts", () => {
  const files = new Map([["package.json", '{ "dependencies": { "left": "1.0.0" } }']]);
  assert.deepEqual(scanFiles(files, ["package-lock.json"]), []);
  assert.equal(scanFiles(files, ["other/package-lock.json"]).length, 1);
});

test("a secret never leaves in full, in a finding or in a text", () => {
  for (const key of [GITHUB, AWS, STRIPE]) {
    const [hit] = scan("a.js", `const k = "${key}";`);
    assert.ok(hit, key.slice(0, 4));
    assert.ok(!JSON.stringify(hit).includes(key));
    assert.ok(hit.quote.includes(`${key.slice(0, 4)}…`));
    assert.equal(maskSecrets(`x ${key} y`), `x ${key.slice(0, 4)}… y`);
  }
  assert.ok(!scan("b.py", 'DB_PASSWORD = "Tr0ub4dor&3x"')[0]!.quote.includes("ub4dor"));
  assert.equal(maskSecrets("nothing to hide here"), "nothing to hide here");
});

test("a finding is gone only when the weakness is gone, not when its line moved", () => {
  const weak = "exec(`ping ${req.query.host}`);", [hit] = scan("s.js", weak);
  assert.equal(hit!.line, 1);
  assert.equal(stillThere(new Map([["s.js", `// new first line\n\n  ${weak}`]]), hit!), true);
  assert.equal(stillThere(new Map([["s.js", 'execFile("ping", [req.query.host]);']]), hit!), false);
  assert.equal(stillThere(new Map(), hit!), false);
  // Renaming something nearby does not repair it.
  assert.equal(stillThere(new Map([["s.js", "exec(`ping -c1 ${req.query.host}`);"]]), hit!), true);
});

test("every finding says who found it, where, and what could happen", () => {
  const hits = SAMPLES.flatMap(([, name, weak]) => scan(name, weak));
  for (const hit of hits) {
    assert.ok(["spear", "chakra", "sword"].includes(hit.by));
    assert.ok(hit.line >= 1 && hit.what.length > 10 && hit.harm.length > 10 && hit.quote.length <= 200);
  }
});

test("a very long line does not hold up the scan", () => {
  const started = Date.now();
  scan("min.js", "exec(`".repeat(20_000) + "a".repeat(80_000));
  scan("min.js", 'password = "'.repeat(16_000));
  assert.ok(Date.now() - started < 2_000, `${Date.now() - started} ms`);
});

test("the password a page compares with is a secret too, and short ones show nothing", () => {
  const line = 'if (password.value === "opensesame") go();';
  assert.equal(maskSecrets(line), 'if (password.value === "open…") go();');
  assert.equal(maskSecrets('if (pwd === "abc12") go();'), 'if (pwd === "…") go();');
  assert.equal(scan("login.js", line)[0]!.quote, 'if (password.value === "open…") go();');
  assert.deepEqual(secretsIn(`${line}\nconst k = "${GITHUB}";\napiKey = "a1b2c3d4e5"`).sort(), [GITHUB, "opensesame", "a1b2c3d4e5"].sort());
});

test("a guard for a test never holds the secret, and fits the weak line but not the repaired one", () => {
  for (const [weak, fixed] of [[`export const key = "${GITHUB}";`, "export const key = process.env.KEY;"], ['DB_PASSWORD = "Tr0ub4dor&3x"', 'DB_PASSWORD = os.environ["DB_PASSWORD"]']]) {
    const guard = guardOf("secret", weak!)!, pattern = new RegExp(guard.pattern, guard.flags);
    assert.ok(!JSON.stringify(guard).includes("a1B2") && !JSON.stringify(guard).includes("Tr0u"));
    assert.deepEqual([pattern.test(weak!), pattern.test(fixed!)], [true, false]);
  }
  assert.equal(guardOf("loose-version", '"left": "*"'), null);
});
