# Research with sources: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps are test first.

**Goal:** A question that needs sources is split into parts, searched on the web by several Claude runs at once, every quote is checked by Bunny, and one run writes
an answer whose statements all carry a checked link.

**Architecture:** A search is an ordinary Host task with a new mark, `tools: "web"`, so approval, connection consent, stopping, limits and token counts are the ones that
exist. `research.server.ts` holds the course of one research and knows nothing of tasks or browsers; the Host hands it `search`, `write` and `read`. Quotes are checked in the
isolated browser with its own empty profile.

**Spec:** `docs/superpowers/specs/2026-12-26-research-with-sources-design.md`

## Global constraints

- Only Claude, at most 4 searches at once, one round, 10 minutes in all (search 6, checking 1, writing 3).
- `tools` is set by the Host alone, never from HTTP. Web runs get no files, commands, project folder, memory or earlier chat that is marked private.
- Never with Local only. Never from a phone.
- No link in the answer that Bunny did not check. Text from pages and models is shown as text: links and pictures in it are removed.

## Review focus

- A page that gives orders, or a quote with a link or picture in it.
- Two parts that find the same page; a page that needs a login, is a PDF or does not load.
- Stop at each stage; the Host restarts in the middle.
- One search fails, all fail, or a run answers in prose instead of the fixed form.
- Claude is not signed in or not allowed by the connection rules: say so and answer from memory.

## Tasks

1. **The mark and the start line** (`orch/types.ts`, `contracts.ts`, `manager.server.ts`, `adapters.server.ts`; `research-access.test.ts`).
   `OrchTask.tools?: "web" | "none"`. `claudeLaunchArgs`: exactly `WebSearch,WebFetch`, or no tools; own short system prompt. Codex, Cline and Ollama refuse such a task.
   `submit` forces Claude, read scope and an empty neutral folder, and ignores model orders in the text. `validateSubmit` never passes `tools` on.
2. **Checking quotes** (`quote-check.server.ts`, `quote-check.test.ts`). `findQuote(page, quote)`: same words in the same order, whatever the spaces, quotation marks, dashes and
   case; "…" joins pieces; under 4 words does not count. `pageReader(dataDirectory)`: text of a public page in the isolated browser, no cookies kept, 20 seconds.
3. **The course of a research** (`research.server.ts`, `research.test.ts`). `plan`, `start`, `stop`, `get`, `snapshot`, `recover`; states `planned, searching, checking, writing,
   completed, failed, stopped, interrupted`; `splitQuestion` with the local model; reading the fixed forms; building the answer.
4. **The Host** (`http.server.ts`, `research-host.test.ts`): `research.plan/start/stop/get`, workstation only; state section `research`, never for phones; token kind `research`.
5. **The Mac app** (`Research.swift`, `HostClient.swift`, `ChatComposer.swift`, window tests): card with parts, **Search the web**, **Just answer**, **Stop**, answer with links and quotes.
   In Auto a question for research gives this card; without Claude or with Local only it is answered directly, from memory, and says so. A SkyDive starts only when chosen.
6. **Texts and full checks:** guide, security model; backend run, page tests, types, lint, Mac build, window tests.
