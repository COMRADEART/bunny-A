# vLLM or Ollama on the Mac: measured 2026-12-31

Apple M6, 32 GB. Qwen3.5 9B with 4-bit weights in both: Ollama 0.40.26 (`qwen3.5:9b`, its MLX runner) and vLLM 0.36.0 with vllm-metal 0.36.0.post1 (`mlx-community/Qwen3.5-9B-MLX-4bit`). 200 tokens per answer, no thinking, fresh text in every run, at most 4 at once, one engine running at a time. Each number is the mean of two rounds that differed by less than 5 %. All words per second are tokens per second of all requests together.

| | Ollama, one at a time (Bunny today) | Ollama, 4 at once | vLLM, 4 at once |
|---|---|---|---|
| 1 short question | 40 | 40 | 28 |
| 4 short questions | 40 | 98 | 79 |
| 1 question about a long file (4,270 tokens) | 23 | 22 | 18 |
| 4 questions about a long file | 22 | 31 | 30 |

**Result.** On this Mac vLLM is not faster than Ollama with the same number of requests at once. The gain comes from letting several requests run together, which Ollama can do too. Bunny holds them back itself (`LocalInferenceQueue`, one slot).

Not measured: other models, more than 4 requests, Windows or Linux with an NVIDIA card, quality of the answers.

## What was built instead

Bunny sends up to three background answers of one model at once and keeps a place free for the owner. Ollama does not report how many requests it answers at once, so Bunny asks for one word beside the running work and counts only what it saw. Same Mac, through Bunny's own gateway and a separate Ollama that chose its number itself, 6 background answers of 200 tokens each, one run each:

| | Before | After |
|---|---|---|
| Qwen3.5 9B, 6 short tasks | 33.9 s | 17.1 s |
| The same with a question of the owner in the middle | 33.1 s, first word after 1.7 s | 15.9 s, first word after 0.4 s |

- Ollama's engine for Apple computers allowed 1 request at once when no size was named, 4 when opened for 16K tokens. Bunny now opens such models for 16K. This is no limit: a model opened for 8K read a text of 12,027 tokens and answered from its beginning.
- Three texts of 20,500 tokens each went one at a time: the question for a free place got no answer in 2.5 s.
- Models in GGUF form go one at a time by default, as before.
