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
  // Gives up on a character whose end is missing.
  std::string give_up();

 private:
  std::string rest_;
};

// Adds the whole characters of a token to `out`. Parsers know control tokens by their number, which a whole piece keeps.
void add_piece(WholeCharacters& characters, const std::string& piece, llama_token token, common_chat_input& out);

class Answer {
 public:
  struct Part {
    std::string content, thinking;
    json tool_calls = json::array();  // as in Ollama: {"id"?, "function":{"name","arguments":{...}}}
    bool empty() const { return content.empty() && thinking.empty() && tool_calls.empty(); }
  };

  // Without `stream` the last part holds everything. It is the same as all parts of a stream together. `vocab` may be null in tests.
  Answer(common_chat_session session, std::vector<std::string> stops, bool stream, const llama_vocab* vocab);

  // What is new after one more token. The beginning of a possible stop word waits for the next token.
  Part add(const std::string& piece, llama_token token);
  // A stop word was found; it and what follows are not part of the answer.
  bool stopped() const { return stopped_; }
  // The rest. Nothing may be added afterwards. Whatever the format of the model is:
  //  - Every tool call that can be read is in `tool_calls`, once.
  //  - Text that the parser put nowhere comes as content: a call that was cut, one to an unknown tool, text after the calls.
  //    Signs of the format alone, like an opened "<think>", are no text.
  //  - Only a format that wraps all calls in one section may make a good call come once more inside such text, where the rest cannot
  //    be cut off without knowing the format. answer_test.cpp runs all templates of llama.cpp and lists those.
  // `end`: the text of the token that ended the answer, for a parser that asked to see it; else empty. It is never text of the model,
  // whatever the parser does with it. The same characters in ordinary tokens are.
  Part finish(const std::string& end = "", llama_token token = LLAMA_TOKEN_NULL);

 private:
  // What is new in a message of the parser.
  Part unsent(const std::string& content, const std::string& thinking);
  void feed(const common_chat_input& chunk);
  // What the parser makes of everything told, up to the longest beginning that it takes.
  struct Reading;
  Reading read() const;
  // What the model wrote and no step of the parser put into the message. `readable`: which of its calls are.
  std::string unread(const Reading& reading, const std::vector<bool>& readable) const;

  common_chat_session session_;
  std::vector<std::string> stops_;
  bool stream_;
  bool stopped_ = false;
  WholeCharacters characters_;
  common_chat_input waiting_;  // not yet given to the session: it may begin a stop word
  common_chat_input begin_;    // what the template wrote already; the parser reads it before the answer
  common_chat_input told_;     // everything given to the session
  size_t written_ = 0;         // its size without the token that ended the answer
  std::vector<size_t> fed_;    // its size after each time
  Part held_;                  // without stream: what would have been sent
  std::string content_, thinking_;  // already sent
};
