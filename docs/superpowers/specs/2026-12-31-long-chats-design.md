# Long chats: cache, auto compact, thinking per model

**Why.** The owner wants local models to reuse what they already read, to keep working in long conversations, and to choose how much a model thinks.

**Measured** (Apple M6, Ollama 0.40.26, a 7,200-token chat): first reading 7.1 s, the next question 0.06 s, because Ollama keeps what it read, also after other work and after the model was closed. One changed word at the beginning: 7.2 s again. Bunny sent only the newest 10 messages, so from the 11th on the beginning changed with every question.

**Design.**
- The Mac app sends the whole chat of the project. The Host decides what the model sees.
- While it fits, nothing is left out and the beginning never changes.
- When it no longer fits, the model summarizes the older part once. The newest part (about 40 % of the room) stays word for word. The summary is then a fixed beginning until the room is full again.
- The summary is found again by a hash of the messages it stands for. An edited message, or a note the owner excluded, therefore never leaves traces in an old summary. Summaries stay in the memory of the Host and are never written to disk.
- If the summary fails, the oldest messages are left out, as before.
- Thinking: one choice for each model, from the levels Ollama reports for it. It counts for the chat and for single tasks. "Deep Think" asks for the most the model offers. Goals, rounds and JSON answers keep their own rule, where long thinking has used up whole answers.

**Not done.** A cache of our own: Ollama's works. Keeping models open longer: a closed model costs 2 s to open and its cache is kept.
