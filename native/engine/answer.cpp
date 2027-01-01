#include "answer.h"

#include <algorithm>

#include "chat-peg-parser.h"

static constexpr const char* REPLACEMENT = "\xEF\xBF\xBD";  // U+FFFD

// How many bytes from `at` are one character. 0: its end is missing. -1: it is none.
static int character_length(const std::string& text, size_t at) {
  const auto byte = [&](size_t i) { return static_cast<unsigned char>(text[i]); };
  const unsigned char first = byte(at);
  if (first < 0x80) return 1;
  const int length = first >= 0xC2 && first <= 0xDF ? 2 : (first & 0xF0) == 0xE0 ? 3 : first >= 0xF0 && first <= 0xF4 ? 4 : -1;
  for (int i = 1; i < length; ++i) {
    if (at + i == text.size()) return 0;
    // The second byte also excludes what is written longer than needed, half pairs and what lies above U+10FFFF.
    const unsigned char low = i > 1 ? 0x80 : first == 0xE0 ? 0xA0 : first == 0xF0 ? 0x90 : 0x80;
    const unsigned char high = i > 1 ? 0xBF : first == 0xED ? 0x9F : first == 0xF4 ? 0x8F : 0xBF;
    if (byte(at + i) < low || byte(at + i) > high) return -1;
  }
  return length;
}

std::string WholeCharacters::add(const std::string& bytes) {
  rest_ += bytes;
  std::string whole;
  size_t at = 0;
  while (at < rest_.size()) {
    const int length = character_length(rest_, at);
    if (length == 0) break;
    if (length < 0) {
      whole += REPLACEMENT;
      ++at;
    } else {
      whole.append(rest_, at, length);
      at += length;
    }
  }
  rest_.erase(0, at);
  return whole;
}

std::string WholeCharacters::give_up() {
  std::string replaced;
  for (size_t i = 0; i < rest_.size(); ++i) replaced += REPLACEMENT;
  rest_.clear();
  return replaced;
}

void add_piece(WholeCharacters& characters, const std::string& piece, llama_token token, common_chat_input& out) {
  const bool continues = !piece.empty() && (static_cast<unsigned char>(piece[0]) & 0xC0) == 0x80;
  if (!piece.empty() && !continues) out.append(common_chat_input(characters.give_up()));
  const std::string whole = characters.add(piece);
  if (whole == piece) out.append(whole, token);
  else out.append(common_chat_input(whole));
}

Answer::Answer(common_chat_session session, std::vector<std::string> stops, bool stream, const llama_vocab* vocab)
    : session_(std::move(session)), stops_(std::move(stops)), stream_(stream) {
  const std::string& begin = session_.generation_prompt();
  begin_ = vocab ? common_chat_input_tokenize(vocab, begin) : common_chat_input(begin);
}

Answer::Part Answer::add(const std::string& piece, llama_token token) {
  add_piece(characters_, piece, token, waiting_);

  size_t ready = waiting_.size();
  for (const std::string& stop : stops_) {
    const size_t found = waiting_.text.find(stop);
    if (found != std::string::npos) {
      stopped_ = true;
      ready = std::min(ready, found);
    }
  }
  if (stopped_) {
    waiting_.truncate(ready);
  } else {
    for (const std::string& stop : stops_) {
      for (size_t length = std::min(stop.size() - 1, waiting_.size()); length > 0; --length) {
        if (waiting_.text.compare(waiting_.size() - length, length, stop, 0, length) != 0) continue;
        ready = std::min(ready, waiting_.size() - length);
        break;
      }
    }
  }
  if (ready == 0) return {};

  const common_chat_input chunk = waiting_.substr(0, ready);
  waiting_ = waiting_.substr(ready);
  told_.append(chunk);
  try {
    session_.feed(chunk);
  } catch (const std::exception&) {
    // Not understood yet; the next token may change that, and finish() has the last word.
  }
  Part part = unsent();
  if (stream_) return part;
  held_.content += part.content;
  held_.thinking += part.thinking;
  return {};
}

Answer::Part Answer::finish() {
  told_.append(waiting_);
  // First as an unfinished text: if the whole cannot be read, because it was cut, this much can.
  try {
    session_.feed(waiting_);
  } catch (const std::exception&) {
  }
  bool unread = false;  // a part of the text is in no field of the message
  try {
    session_.finish();
  } catch (const std::exception&) {
    unread = true;
  }
  const Part rest = unsent();
  Part part = std::move(held_);
  part.content += rest.content;
  part.thinking += rest.thinking;
  const common_chat_msg& message = session_.msg();
  std::vector<size_t> broken_calls;
  for (size_t i = 0; i < message.tool_calls.size(); ++i) {
    const common_chat_tool_call& call = message.tool_calls[i];
    json arguments = json::parse(call.arguments.empty() ? "{}" : call.arguments, nullptr, false);
    if (!arguments.is_object()) {  // for example because the answer ended in the middle of this call
      broken_calls.push_back(i);
      continue;
    }
    json entry = json::object();
    if (!call.id.empty()) entry["id"] = call.id;
    entry["function"] = {{"name", call.name}, {"arguments", std::move(arguments)}};
    part.tool_calls.push_back(std::move(entry));
  }
  // A text that the parser of this template does not understand at all is shown as it is.
  if (message.empty() && content_.empty() && thinking_.empty()) part.content = told_.text;
  else if (unread || !broken_calls.empty()) part.content += unread_text(broken_calls);
  return part;
}

std::string Answer::unread_text(const std::vector<size_t>& broken_calls) const {
  const common_peg_arena& parser = session_.parser();
  if (parser.empty()) return "";  // then every text is content
  common_chat_input input = begin_;
  input.append(told_);
  // Strict, unlike the session: an unfinished call is an error, and the result says where the last finished thing ends.
  common_peg_parse_context all(input.text, input.tokens);
  const common_peg_parse_result result = parser.parse(all);
  const size_t end = result.fail() ? std::clamp(result.end, begin_.size(), input.size()) : input.size();

  std::string unread;
  if (!broken_calls.empty()) {
    const common_chat_input understood = input.substr(0, end);
    common_peg_parse_context again(understood.text, understood.tokens);
    size_t call = 0;
    again.ast.visit(parser.parse(again), [&](const common_peg_ast_node& node) {
      if (node.tag != common_chat_peg_builder::TOOL) return;
      if (std::count(broken_calls.begin(), broken_calls.end(), call++)) unread += std::string(node.text) + "\n";
    });
  }
  return unread + input.text.substr(end);
}

Answer::Part Answer::unsent() {
  const common_chat_msg& message = session_.msg();
  Part part;
  // What was sent cannot be taken back. Where the parser changed its mind, nothing comes until its text has grown past that.
  const auto take = [](const std::string& now, std::string& sent, std::string& out) {
    if (now.size() <= sent.size() || now.compare(0, sent.size(), sent) != 0) return;
    out = now.substr(sent.size());
    sent = now;
  };
  take(message.content, content_, part.content);
  take(message.reasoning_content, thinking_, part.thinking);
  return part;
}
