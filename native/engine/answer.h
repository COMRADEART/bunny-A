// From the tokens of a model to the text, thoughts and tool calls of an answer.
#pragma once

#include <string>
#include <vector>

#include "chat.h"
#include "protocol.h"

// Passes on only whole UTF-8 characters: the bytes of one may come in several tokens. Bytes that are no UTF-8 become U+FFFD.
// The rest of a character that never came is not shown.
class WholeCharacters {
 public:
  std::string add(const std::string& bytes);

 private:
  std::string rest_;
};

class Answer {
 public:
  struct Part {
    std::string content, thinking;
    json tool_calls = json::array();  // as in Ollama: {"id"?, "function":{"name","arguments":{...}}}
    bool empty() const { return content.empty() && thinking.empty() && tool_calls.empty(); }
  };

  // Without `stream` the text is taken apart only once, at the end, and the last part holds all of it.
  Answer(common_chat_session session, std::vector<std::string> stops, bool stream);

  // What is new after one more token. The beginning of a possible stop word waits for the next token.
  Part add(const std::string& piece, llama_token token);
  // A stop word was found; it and what follows are not part of the answer.
  bool stopped() const { return stopped_; }
  // The rest, with all tool calls. Nothing may be added afterwards.
  Part finish();

 private:
  Part unsent();

  common_chat_session session_;
  std::vector<std::string> stops_;
  bool stream_;
  bool stopped_ = false;
  WholeCharacters characters_;
  common_chat_input waiting_;  // not yet given to the session: it may begin a stop word
  std::string text_;           // everything given to the session
  std::string content_, thinking_;  // already sent
};
