// From the body of a request, as Ollama takes it, to what llama.cpp's templates and samplers take.
#pragma once

#include <optional>
#include <string>
#include <vector>

#include "chat.h"
#include "protocol.h"
#include "sampling.h"

struct Question {
  std::string model;  // empty if the body names none
  bool stream = true;
  common_chat_templates_inputs inputs;  // messages, tools, the schema of the format, thinking
  common_params_sampling sampling;      // the options; grammar and triggers come from the template
  int num_predict = -1;                 // the most tokens of the answer; 0 or less: until the place is full
  std::vector<std::string> stops;
};

// `chat`: the body of /api/chat, else that of /api/generate, whose prompt becomes one user message.
// Throws EngineError BAD_REQUEST for a wrong type and for what the engine cannot do. Unknown fields and options are ignored.
Question read_question(bool chat, const json& body);

// The template applied, and the sampling completed with its grammar.
// Throws EngineError BAD_REQUEST if the template refuses the messages. `vocab` may be null in tests.
common_chat_session open_session(const common_chat_templates* templates, const llama_vocab* vocab, Question& question);

// Text that came from a message never becomes a control token.
std::vector<llama_token> prompt_tokens(const llama_vocab* vocab, const common_chat_prompt& prompt);

// The most characters that one token of this model stands for, blanks not counted. 0: nothing is certain, because the vocabulary
// changes or drops a part of the text, or is of a kind that was not checked for that.
size_t longest_token(const llama_model* model);
// prompt_tokens gives at least this many. Quick also for a text of many megabytes. `longest` comes from longest_token.
size_t fewest_tokens(const llama_vocab* vocab, const common_chat_prompt& prompt, size_t longest);
