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
