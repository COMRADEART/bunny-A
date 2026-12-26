// README.md (what Bunny is), docs/GUIDE.md (how to use it) and BUNNY_A_TODO.md (what is open) are the three documents
// people read. This holds them to the code.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
const documents = ["README.md", "docs/GUIDE.md", "BUNNY_A_TODO.md"];

test("every link to a file in the documents leads somewhere", () => {
  const dead = documents.flatMap((path) => [...read(path).matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)]
    .filter(([, target]) => !existsSync(join(root, dirname(path), target))).map(([, target]) => `${path}: ${target}`));
  assert.deepEqual(dead, []);
});

test("the commands in README.md exist", () => {
  const { scripts } = JSON.parse(read("package.json"));
  const missing = [...read("README.md").matchAll(/npm run ([\w:-]+)/g)].map(([, name]) => name).filter((name) => !scripts[name]);
  assert.deepEqual(missing, []);
});

test("the guide is about this version and lists exactly the chat commands the Mac app has", () => {
  const guide = read("docs/GUIDE.md");
  assert.ok(guide.includes(`version ${JSON.parse(read("package.json")).version}`), "the guide names the current version");
  const app = [...read("native/macos/BunnyA/ChatComposer.swift").matchAll(/SlashCommandItem\(id: "(\/\w+)"/g)].map(([, id]) => id).sort();
  const listed = [...guide.split("### Commands")[1].split("\n#")[0].matchAll(/^\| `(\/\w+)/gm)].map(([, id]) => id).sort();
  assert.deepEqual(listed, app);
});
