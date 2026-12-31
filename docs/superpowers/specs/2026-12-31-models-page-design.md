# Models page: download local models that fit this computer, and vLLM beside Ollama

**Why.** Today a model is installed in the terminal, and the owner has to guess whether it fits. The owner wants to find, download and remove models inside Bunny, see what this computer can run, and have vLLM as a second engine.

**Approved** by the owner on 2026-12-31, with models that read and write (text, code, pictures shown to them) first, and Ollama before vLLM.

## Goals
- Settings → Models shows this computer (chip or graphics card, memory, free disk), the installed models, suggested models by kind (Chat, Coding, Vision, Search) and a search of Hugging Face.
- Every model shows its exact download size and a verdict before anything is downloaded: **Runs well**, **Tight**, **Too big**, **Not enough disk**.
- Download with progress, stop, continue, and delete.
- Part 2: vLLM as an optional engine, for several agents asking at once.

## Not goals
- Models that create pictures, video or speech. They need another engine and other screens: a later step.
- Converting or training models, accounts at Hugging Face, models that need an accepted licence there (they are shown as such).
- Bunny never downloads, updates or deletes a model by itself.

## Constraints
- Only `model-gateway.server.ts` talks to Ollama. Models are managed on the Ollama of this computer, also when `OLLAMA_HOST` names another.
- No new dependency. No telemetry. Outside requests go only to `registry.ollama.ai` and `huggingface.co`, and only after the owner opens the list, searches or downloads. Nothing about the computer is sent.
- A paired phone can neither see nor start any of this.
- Names of suggested models are kept in Bunny; their sizes are always asked, never written down.

## Fit
`need = size × 1.15 + 1 GB` (the weights, the conversation and the engine).
- Disk: free space must be at least `size + 10 GB`, else **Not enough disk** (not for an installed model).
- Memory shared with graphics (Mac), or no graphics card: well up to 50 % of the memory, tight up to 75 %, else too big.
- With an NVIDIA card: well when `need` fits in its memory; tight up to 75 % of the computer's memory (partly on the processor, slower); else too big.
"Too big" can still be downloaded after a second question; the owner decides about their own computer.

## Approaches
1. **Ollama's own downloads, sizes from the registries (chosen).** Ollama checks every file, continues where it stopped, and the models work in everything Bunny does at once. Both registries answer the same question (`/v2/<repo>/manifests/<tag>`) with exact sizes.
2. Bunny downloads files itself: works for every engine, but repeats checking, continuing and storing, and Ollama would need a second copy.
3. Reading the web page of the Ollama library for a full list: no promise that it stays the same. Hugging Face has a real search instead.

## Part 2, vLLM (own plan after part 1)
- Mac: `vllm-metal` (Apple Silicon, macOS 15 or later) through Homebrew, installed only when the owner presses Install and confirms. Windows needs WSL with an NVIDIA card: last.
- One server that Bunny starts on this computer only (`127.0.0.1`), with a random key, for one model at a time, with a memory limit; it is stopped when unused.
- Its models come from Hugging Face in its own format, so they are a separate download, labelled "for vLLM".
- The queue for local answers lets several requests run at once only on vLLM. Ollama stays the default and keeps its one-at-a-time rule.
- Before it is offered, it is measured on this Mac against Ollama with 1 and 4 requests at once. If it does not help here, the owner hears that first.
