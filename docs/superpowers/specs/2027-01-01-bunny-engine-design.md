# Bunny Engine: design

Approved in conversation by the owner on 2027-01-01, including llama.cpp as a new dependency.

## What and why

Bunny runs its local models itself, in a program of its own, instead of sending everything to Ollama. The owner has not said
which shortcoming of Ollama matters most, so the aims are our reading: no second app to install, work that Goals can reuse
between steps and after a restart, and a known number of places instead of a guessed one.

"Blood language" in the approval is read as "low-level language": C++ for the engine, Metal (through llama.cpp) for the maths.

## Goals

- One native program, `bunny-engine`, started and stopped by the Host.
- At least as fast as Ollama with the same model file, and answers that are as good. Otherwise it does not become the default.
- What a model has read is kept between requests and across a restart.
- The owner's chat goes before background work.
- Nothing outside this computer, and no other program on it, can send it requests.

## Not goals

- Our own matrix maths, model formats or training.
- Windows in this round. Ollama stays there, and for every model or request the engine cannot do.
- Pictures and embeddings in this round: they stay with Ollama.

## Would be a failure

Two engines filling the 32 GB of the Mac together; a silent change of model or engine; conversations readable on disk by
sandboxed programs; slower answers sold as progress.

## Approaches

| | Trade-off |
|---|---|
| **Own program on the llama.cpp library (chosen)** | Queue, memory and saved work are ours. We follow its interface when we update the pin. |
| Start the finished `llama-server` | Less work, but its queue and its cache, so hardly an engine of our own. |
| Everything from scratch | Full control, far longer, and probably slower than years of tuned Metal code. |
| MLX | Strong on a Mac, not a way to Windows with one code base. |

## How it works

- **Connection:** lines of JSON over the program's own input and output. There is no network port. When the Host ends, the
  input closes and the engine stops.
- **The door stays:** `model-gateway.server.ts` decides between Ollama and the engine and returns the same answer form, so
  chats, Goals and Missions do not change.
- **Models:** it opens the GGUF file Ollama already downloaded, read only. Models Ollama keeps in its own split form
  (`qwen3.5:9b`, `inkling-2-mini` and `nemotron-3.5-bolt:e4b` here) need a separate GGUF download and are not part of this round.
- **Places:** two for background work and one for the owner. A request goes to the place whose conversation begins most like it.
- **Memory:** the Host checks before loading. Too little: a clear message, never a try.
- **Saved work:** written when a model is closed, in Bunny's state folder, readable by the owner only, at most 8 GB, removed after
  24 hours without use, and closed to sandboxed programs.

## Order

1. Part 1 (plan of 2027-01-01): the engine, its connection to Bunny, off by default, and the measurement against Ollama with
   `qwen3:30b-a3b`, whose file both engines can use.
2. The owner decides with the numbers.
3. Part 2, only after a yes: the choice on the Models page, the engine inside the Mac app, downloads of its own, Inkling
   (llama.cpp v1.3.0 lists `inkling2`; not tried yet), then the default.

## Left to the builder

Names inside the C++ files, the wording of log lines, the size of the work given to the graphics chip at once.
