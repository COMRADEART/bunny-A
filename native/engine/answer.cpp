#include "answer.h"

#include <algorithm>
#include <tuple>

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
  feed(chunk);
  Part part = unsent();
  if (stream_) return part;
  held_.content += part.content;
  held_.thinking += part.thinking;
  return {};
}

Answer::Part Answer::finish() {
  feed(waiting_);
  try {
    session_.finish();
  } catch (const std::exception&) {
    // What was understood before stays in the message, and unread() finds the rest.
  }
  const Part last = unsent();
  Part part = std::move(held_);
  part.content += last.content;
  part.thinking += last.thinking;
  std::vector<bool> readable;
  for (const common_chat_tool_call& call : session_.msg().tool_calls) {
    json arguments = json::parse(call.arguments.empty() ? "{}" : call.arguments, nullptr, false);
    readable.push_back(arguments.is_object());
    if (!readable.back()) continue;  // for example because the answer ended in the middle of this call
    json entry = json::object();
    if (!call.id.empty()) entry["id"] = call.id;
    entry["function"] = {{"name", call.name}, {"arguments", std::move(arguments)}};
    part.tool_calls.push_back(std::move(entry));
  }
  part.content += unread(readable);
  return part;
}

void Answer::feed(const common_chat_input& chunk) {
  told_.append(chunk);
  fed_.push_back(told_.size());
  try {
    session_.feed(chunk);
  } catch (const std::exception&) {
    // Not understood yet; the next token may change that, and finish() has the last word.
  }
}

std::string Answer::unread(const std::vector<bool>& readable) const {
  const common_peg_arena& parser = session_.parser();
  if (parser.empty()) return "";  // then every text is content
  common_chat_input input = begin_;
  input.append(told_);
  const auto parse = [&](size_t size, common_peg_parse_flags flags) {
    const common_chat_input part = input.substr(0, size);
    common_peg_parse_context context(part.text, part.tokens, flags);
    common_peg_parse_result result = parser.parse(context);
    return std::make_pair(std::move(result), std::move(context.ast));
  };

  // The longest beginning that the parser takes: the message of the session comes from it.
  size_t size = input.size();
  auto [result, nodes] = parse(size, COMMON_PEG_PARSE_FLAG_LENIENT | COMMON_PEG_PARSE_FLAG_COMPLETE);
  if (result.fail()) {
    const auto bad = std::partition_point(fed_.begin(), fed_.end(), [&](size_t fed) {
      return !parse(begin_.size() + fed, COMMON_PEG_PARSE_FLAG_LENIENT).first.fail();
    });
    size = begin_.size() + (bad == fed_.begin() ? 0 : *(bad - 1));
    std::tie(result, nodes) = parse(size, COMMON_PEG_PARSE_FLAG_LENIENT);
  }

  // The calls, in the order of the message. Some formats mark each of them as a whole, some only its parts, and some do both.
  struct Call { size_t start, end; bool whole, finished; };
  std::vector<Call> calls;
  size_t told = begin_.size();  // the end of the last thing that is in the message
  nodes.visit(result, [&](const common_peg_ast_node& node) {
    using Tags = common_chat_peg_builder;
    if (node.tag == Tags::CONTENT || node.tag == Tags::REASONING) told = std::max(told, node.end);
    else if (node.tag == Tags::TOOL) calls.push_back({node.start, node.end, true, !node.is_partial});
    else if (node.tag == Tags::TOOL_OPEN && !(calls.size() && calls.back().whole && node.start < calls.back().end)) calls.push_back({node.start, node.end, false, false});
    else if (calls.size() && !calls.back().whole && node.tag.compare(0, 5, "tool-") == 0) {
      calls.back().end = std::max(calls.back().end, node.end);
      calls.back().finished = node.tag == Tags::TOOL_CLOSE && !node.is_partial;
    }
  });
  std::string broken;         // calls that are finished and yet cannot be read
  size_t cut = input.size();  // where a call begins whose end is missing
  for (size_t i = 0; i < calls.size(); ++i) {
    const bool read = i < readable.size() && readable[i];
    if (!read && !calls[i].finished) {
      cut = calls[i].start;
      break;
    }
    if (!read) broken += input.text.substr(calls[i].start, calls[i].end - calls[i].start) + "\n";
    told = std::max(told, calls[i].end);
  }
  // Strictly read, what is unfinished is an error, and the result says where the last finished thing ends, its signs included.
  const size_t finished = result.success() ? result.end : parse(input.size(), COMMON_PEG_PARSE_FLAG_NONE).first.end;
  told = std::max(told, std::min(finished, cut));
  const size_t from = input.text.find_first_not_of(" \n\r\t", told);
  if (from == std::string::npos) return broken;
  const std::string rest = input.text.substr(from);
  // A sign around the thoughts, whole or cut, says nothing.
  const auto is_sign = [&](const std::string& tag) {
    const size_t first = tag.find_first_not_of(" \n\r\t"), last = rest.find_last_not_of(" \n\r\t");
    return first != std::string::npos && tag.compare(first, last + 1, rest, 0, last + 1) == 0;
  };
  const auto& ends = session_.thinking_end_tags();
  if (is_sign(session_.thinking_start_tag()) || std::any_of(ends.begin(), ends.end(), is_sign)) return broken;
  return broken + rest;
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
