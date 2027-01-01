#include "answer.h"

#include <algorithm>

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

Answer::Answer(common_chat_session session, std::vector<std::string> stops, bool stream)
    : session_(std::move(session)), stops_(std::move(stops)), stream_(stream) {}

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
  if (!stream_ || ready == 0) return {};

  const common_chat_input chunk = waiting_.substr(0, ready);
  waiting_ = waiting_.substr(ready);
  text_ += chunk.text;
  try {
    session_.feed(chunk);
  } catch (const std::exception&) {
    // Not understood yet; the next token may change that, and finish() has the last word.
  }
  return unsent();
}

Answer::Part Answer::finish() {
  text_ += waiting_.text;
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
  Part part = unsent();
  const common_chat_msg& message = session_.msg();
  for (const common_chat_tool_call& call : message.tool_calls) {
    json arguments = json::parse(call.arguments.empty() ? "{}" : call.arguments, nullptr, false);
    if (!arguments.is_object()) {  // for example because the answer ended in the middle of this call
      unread = true;
      continue;
    }
    json entry = json::object();
    if (!call.id.empty()) entry["id"] = call.id;
    entry["function"] = {{"name", call.name}, {"arguments", std::move(arguments)}};
    part.tool_calls.push_back(std::move(entry));
  }
  // A text that the parser of this template does not understand at all is shown as it is.
  if (message.empty() && content_.empty() && thinking_.empty()) part.content = text_;
  else if (unread) part.content += text_after_shown();
  return part;
}

// The text from the first tool call on: what follows the thoughts and the content that were shown.
std::string Answer::text_after_shown() const {
  size_t at = 0;
  const auto skip = [&](const std::string& shown) {
    const size_t found = shown.empty() ? std::string::npos : text_.find(shown, at);
    if (found != std::string::npos) at = found + shown.size();
    return found != std::string::npos;
  };
  if (skip(thinking_)) {
    for (const std::string& end : session_.thinking_end_tags())
      if (skip(end)) break;
  }
  skip(content_);
  at = text_.find_first_not_of(" \n\r\t", at);
  return at == std::string::npos ? "" : text_.substr(at);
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
