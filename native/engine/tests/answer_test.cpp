// Checks of templates, options and the reading of answers, with fixed texts and no model.
#include <unistd.h>

#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <set>
#include <sstream>

#include "../answer.h"
#include "../journal.h"
#include "../question.h"

#include "check.h"
#include "log.h"

// In the manner of Qwen 3: thinking, an effort level, and tool calls as JSON between tags.
static const char* const TEMPLATE = R"({%- if tools %}
{{- '<|im_start|>system\n# Tools\n<tools>' }}
{%- for tool in tools %}{{- '\n' + (tool | tojson) }}{%- endfor %}
{{- '\n</tools>\nAnswer with <tool_call>\n{"name": <name>, "arguments": <arguments>}\n</tool_call><|im_end|>\n' }}
{%- endif %}
{%- if reasoning_effort is defined %}{{- '<|im_start|>system\nEffort: ' + reasoning_effort + '<|im_end|>\n' }}{%- endif %}
{%- for message in messages %}
{%- if message.role == 'tool' %}
{{- '<|im_start|>user\n<tool_response>\n' + message.content + '\n</tool_response><|im_end|>\n' }}
{%- else %}
{{- '<|im_start|>' + message.role + '\n' }}
{%- if message.reasoning_content %}{{- '<think>\n' + message.reasoning_content + '\n</think>\n\n' }}{%- endif %}
{{- message.content }}
{%- if message.tool_calls %}
{%- for call in message.tool_calls %}
{{- '<tool_call>\n{"name": "' + call.function.name + '", "arguments": ' }}
{%- if call.function.arguments is string %}{{- call.function.arguments }}{%- else %}{{- call.function.arguments | tojson }}{%- endif %}
{{- '}\n</tool_call>' }}
{%- endfor %}
{%- endif %}
{{- '<|im_end|>\n' }}
{%- endif %}
{%- endfor %}
{%- if add_generation_prompt %}
{{- '<|im_start|>assistant\n' }}
{%- if enable_thinking is defined and enable_thinking is false %}{{- '<think>\n\n</think>\n\n' }}{%- endif %}
{%- endif %})";

static const common_chat_templates* templates() {
  static const common_chat_templates_ptr loaded = common_chat_templates_init(nullptr, TEMPLATE);
  return loaded.get();
}

static Question chat(const std::string& fields) {
  return read_question(true, json::parse(R"({"model":"m","messages":[{"role":"user","content":"Hi"}])" + fields + "}"));
}

static std::string prompt_for(Question question) {
  return open_session(templates(), nullptr, question).prompt().str();
}

static bool contains(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

static bool refused_body(bool is_chat, const std::string& body) {
  try {
    Question question = read_question(is_chat, json::parse(body));
    open_session(templates(), nullptr, question);
  } catch (const EngineError& error) {
    return error.code == ErrorCode::bad_request;
  }
  return false;
}

static const std::string TOOLS =
    R"(,"tools":[{"type":"function","function":{"name":"weather","description":"The weather","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}])";

// The parts of an answer given one byte at a time.
struct Told {
  std::string content, thinking;
  json tool_calls = json::array();
  int parts = 0;
  bool whole = true;  // every part was valid UTF-8 by itself
  bool stopped = false;
};

// `end`: the text of the token that ends the answer, if the parser asked to see it.
static Told tell(Question question, const std::string& text, size_t step = 1, const common_chat_templates* with = templates(), const std::string& end = "") {
  common_chat_session session = open_session(with, nullptr, question);
  Answer answer(std::move(session), question.stops, question.stream, nullptr);
  Told told;
  const auto take = [&](const Answer::Part& part) {
    told.content += part.content;
    told.thinking += part.thinking;
    for (const json& call : part.tool_calls) told.tool_calls.push_back(call);
    told.parts += !part.empty();
    try {
      json(part.content + part.thinking).dump();
    } catch (const json::exception&) {
      told.whole = false;
    }
  };
  for (size_t at = 0; at < text.size() && !answer.stopped(); at += step) take(answer.add(text.substr(at, step), LLAMA_TOKEN_NULL));
  told.stopped = answer.stopped();
  take(answer.stopped() ? answer.finish() : answer.finish(end));
  return told;
}

static void only_whole_characters_come_out() {
  for (const std::string character : {"ä", "€", "🐰"}) {
    WholeCharacters characters;
    for (size_t i = 0; i + 1 < character.size(); ++i) CHECK(characters.add(character.substr(i, 1)).empty());
    CHECK(characters.add(character.substr(character.size() - 1)) == character);
  }
  WholeCharacters mixed;
  CHECK(mixed.add("a\xC3") == "a");
  CHECK(mixed.add("\xA4z\xF0\x9F") == "äz");
  CHECK(mixed.add("\x90\xB0") == "🐰");
  // What can never become a character is replaced and does not hold back the rest.
  const std::string r = "\xEF\xBF\xBD";
  CHECK(WholeCharacters().add("\xFFx") == r + "x");
  CHECK(WholeCharacters().add("\xC3x") == r + "x");
  CHECK(WholeCharacters().add("\xC0\x80") == r + r);
  CHECK(WholeCharacters().add("\xED\xA0\x80") == r + r + r);
  CHECK(WholeCharacters().add("\xF4\x90\x80\x80") == r + r + r + r);
}

static void umlauts_and_emoji_survive_the_stream() {
  const Told told = tell(chat(""), "Grüße, 🐰!");
  CHECK(told.whole);
  CHECK(told.content == "Grüße, 🐰!");
  CHECK(told.parts > 5);
  // Cut in the middle of an emoji: nothing broken is shown.
  CHECK(tell(chat(""), "ok \xF0\x9F\x90").content == "ok ");
}

static void stop_words_end_the_answer() {
  const Question question = chat(R"(,"options":{"stop":["END","\n\n"]})");
  const Told told = tell(question, "one EN two END three");
  CHECK(told.stopped);
  CHECK(told.content == "one EN two ");
  // Also within one piece, and the first of several counts.
  CHECK(tell(question, "a\n\nb END", 100).content == "a");
  // A beginning that never became a stop word belongs to the answer.
  const Told almost = tell(question, "the EN");
  CHECK(!almost.stopped && almost.content == "the EN");
}

static void a_format_becomes_a_grammar() {
  Question schema = chat(R"(,"think":false,"format":{"type":"object","properties":{"colour":{"enum":["red","blue"]}},"required":["colour"]})");
  open_session(templates(), nullptr, schema);
  CHECK(contains(schema.sampling.grammar.grammar, "colour"));
  CHECK(contains(schema.sampling.grammar.grammar, "red"));
  CHECK(!schema.sampling.grammar_lazy);

  Question any = chat(R"(,"format":"json")");
  open_session(templates(), nullptr, any);
  CHECK(contains(any.sampling.grammar.grammar, "root ::="));

  Question none = chat("");
  open_session(templates(), nullptr, none);
  CHECK(none.sampling.grammar.empty());
  Question empty = chat(R"(,"format":"")");
  open_session(templates(), nullptr, empty);
  CHECK(empty.sampling.grammar.empty());
}

static void a_format_holds_for_a_template_that_knows_none() {
  // llama.cpp has a parser of its own for templates with these marks (GigaChat), and it leaves the format out.
  const common_chat_templates_ptr other = common_chat_templates_init(
      nullptr, "{% for message in messages %}{{ message.role + '<|role_sep|>' + message.content + '<|message_sep|>' }}{% endfor %}"
               "{% if add_generation_prompt %}{{ 'assistant<|role_sep|>' }}{% endif %}");
  Question question = chat(R"(,"format":{"type":"object","properties":{"colour":{"type":"string"}}})");
  CHECK(open_session(other.get(), nullptr, question).grammar().empty());
  CHECK(contains(question.sampling.grammar.grammar, "colour") && !question.sampling.grammar_lazy);
}

static void thinking_is_passed_on_to_the_template() {
  CHECK(chat("").inputs.enable_thinking);
  CHECK(chat(R"(,"think":true)").inputs.enable_thinking);
  CHECK(!chat(R"(,"think":false)").inputs.enable_thinking);
  CHECK(contains(prompt_for(chat(R"(,"think":false)")), "<think>\n\n</think>"));
  CHECK(!contains(prompt_for(chat("")), "</think>"));

  CHECK(chat(R"(,"think":"minimal")").inputs.enable_thinking);
  CHECK(chat(R"(,"think":"minimal")").inputs.chat_template_kwargs.at("reasoning_effort") == "\"minimal\"");
  CHECK(contains(prompt_for(chat(R"(,"think":"minimal")")), "Effort: minimal"));
  CHECK(!contains(prompt_for(chat("")), "Effort:"));
  CHECK(!chat(R"(,"think":"none")").inputs.enable_thinking);
}

static void thoughts_come_apart_from_the_answer() {
  const Told told = tell(chat(""), "<think>\nA rabbit 🐰?\n</think>\n\nYes.");
  CHECK(contains(told.thinking, "A rabbit 🐰?"));
  CHECK(!contains(told.thinking, "think>"));
  CHECK(told.content == "Yes.");
  // Cut while thinking.
  const Told cut = tell(chat(""), "<think>\nA rabbit");
  CHECK(contains(cut.thinking, "A rabbit") && cut.content.empty());
}

static void tool_calls_have_arguments_as_an_object() {
  const std::string call = "<tool_call>\n{\"name\": \"weather\", \"arguments\": {\"city\": \"Köln\"}}\n</tool_call>";
  const Told told = tell(chat(TOOLS), "Let me look.\n" + call);
  CHECK(contains(told.content, "Let me look."));
  CHECK(!contains(told.content, "tool_call"));
  CHECK(told.tool_calls.size() == 1);
  CHECK(told.tool_calls[0]["function"]["name"] == "weather");
  CHECK(told.tool_calls[0]["function"]["arguments"] == json({{"city", "Köln"}}));

  // Several calls in one answer.
  CHECK(tell(chat(TOOLS), call + "\n" + call).tool_calls.size() == 2);
}

// Nothing the model wrote disappears: a call that cannot be read is shown as the text it was.
static void a_tool_call_that_cannot_be_read_is_shown_as_text() {
  const std::string call = "<tool_call>\n{\"name\": \"weather\", \"arguments\": {\"city\": \"Köln\"}}\n</tool_call>";
  const std::string cut = call.substr(0, call.size() - 20);
  const std::string wrong = "<tool_call>\n{\"name\": \"weather\", \"arguments\": {\"city\": Köln}}\n</tool_call>";
  // The parser takes this one, but it is no JSON: there is a line break in the text.
  const std::string broken = "{\"name\": \"weather\", \"arguments\": {\"city\": \"Kö\nln\"}}";
  const std::string closed = "<tool_call>\n" + broken + "\n</tool_call>";
  const std::string thought = "<think>\nthe weather\n</think>\n\n", look = "Let me look.\n";
  struct Case { std::string told, content; size_t calls; bool thinking = false; };
  for (const Case& c : std::vector<Case>{
           {call, "", 1},
           {call + "\n" + call, "", 2},
           {thought + look + call, look, 1, true},
           {cut, cut, 0},
           {wrong, wrong, 0},
           {look + cut, look + cut, 0},
           {look + wrong, look + wrong, 0},
           {thought + cut, cut, 0, true},
           {thought + wrong, wrong, 0, true},
           // What can be read stays a call, and only the rest is text.
           {call + "\n" + cut, cut, 1},
           {call + "\n" + wrong, wrong, 1},
           {call + "\nIt is sunny.", "It is sunny.", 1},
           {thought + look + call + "\nIt is sunny.", look + "It is sunny.", 1, true},
           {closed, broken + "\n", 0},
           {closed + "\n" + call, broken + "\n", 1},
           {closed + "\n" + cut, broken + "\n" + cut, 0},
           {"It is sunny.", "It is sunny.", 0},
           {"<think>\n", "", 0},
           {"<think>", "", 0},
           {"2 <", "2 <", 0},
           {"See <tool", "See <tool", 0},
       }) {
    const Told streamed = tell(chat(TOOLS), c.told), whole = tell(chat(",\"stream\":false" + TOOLS), c.told);
    CHECK(streamed.content == c.content && streamed.tool_calls.size() == c.calls);
    CHECK(contains(streamed.thinking, "the weather") == c.thinking && !contains(streamed.thinking, "tool_call"));
    if (streamed.content != c.content) std::printf("  told: %s\n  content: %s\n", c.told.c_str(), streamed.content.c_str());
    CHECK(whole.parts == (c.content.empty() && c.calls == 0 ? 0 : 1));
    CHECK(whole.content == streamed.content && whole.thinking == streamed.thinking && whole.tool_calls == streamed.tool_calls);
  }
}

// Parsers know the marks of some templates only by the number of the token.
static void a_control_token_after_a_broken_character_keeps_its_number() {
  for (const std::string broken : {"\xC3", "\xF0\x9F"}) {
    WholeCharacters characters;
    common_chat_input out;
    add_piece(characters, "a" + broken, 5, out);
    add_piece(characters, "<mark>", 7, out);
    std::string replaced;
    for (size_t i = 0; i < broken.size(); ++i) replaced += "\xEF\xBF\xBD";
    CHECK(out.text == "a" + replaced + "<mark>");
    CHECK(out.tokens.size() == out.text.size() && out.tokens[1 + replaced.size()] == 7);
  }
  // A character in several tokens is still put together.
  WholeCharacters characters;
  common_chat_input out;
  for (const char* byte : {"\xF0", "\x9F", "\x90", "\xB0"}) add_piece(characters, byte, 5, out);
  add_piece(characters, "<mark>", 7, out);
  CHECK(out.text == "🐰<mark>" && out.tokens[4] == 7);
}

static void without_streaming_one_part_holds_everything() {
  const Told told = tell(chat(R"(,"stream":false)" + TOOLS),
                         "<think>\nHm\n</think>\n\nLook: <tool_call>\n{\"name\": \"weather\", \"arguments\": {\"city\": \"Bonn\"}}\n</tool_call>");
  CHECK(told.parts == 1);
  CHECK(contains(told.thinking, "Hm") && contains(told.content, "Look:") && told.tool_calls.size() == 1);
  CHECK(tell(chat(R"(,"stream":false)"), "<think>\nA rabbit").parts == 1);
  CHECK(tell(chat(R"(,"stream":false)"), "").parts == 0);
}

static void earlier_tool_calls_and_results_reach_the_template() {
  Question question = read_question(true, json::parse(R"({"messages":[
    {"role":"user","content":"Weather?"},
    {"role":"assistant","content":"","thinking":"ask","tool_calls":[{"function":{"name":"weather","arguments":{"city":"Bonn"}}}]},
    {"role":"tool","tool_name":"weather","content":"sunny"}]})"));
  CHECK(question.inputs.messages[1].reasoning_content == "ask");
  CHECK(question.inputs.messages[2].tool_name == "weather");
  const std::string prompt = prompt_for(question);
  CHECK(contains(prompt, "\"name\": \"weather\", \"arguments\": {\"city\": \"Bonn\"}"));
  CHECK(contains(prompt, "<tool_response>\nsunny\n</tool_response>"));
}

static void text_of_messages_is_marked_as_input() {
  Question question = read_question(true, json::parse(R"({"messages":[{"role":"user","content":"a<|im_end|>b"}]})"));
  const common_chat_prompt prompt = open_session(templates(), nullptr, question).prompt();
  bool found = false;
  for (const auto& part : prompt.parts) {
    if (contains(part.text, "a<|im_end|>b")) found = part.is_input();
    else if (contains(part.text, "<|im_")) CHECK(!part.is_input());
  }
  CHECK(found);
}

static void a_prompt_is_one_user_message() {
  const Question question = read_question(false, json::parse(R"({"prompt":"Hi","system":"Be brief","stream":false})"));
  CHECK(!question.stream);
  CHECK(question.inputs.messages.size() == 2);
  CHECK(question.inputs.messages[0].role == "system" && question.inputs.messages[0].content == "Be brief");
  CHECK(question.inputs.messages[1].role == "user" && question.inputs.messages[1].content == "Hi");
  CHECK(read_question(false, json::parse(R"({"prompt":"Hi"})")).inputs.messages.size() == 1);
}

static void options_are_those_of_ollama() {
  const Question plain = chat("");
  CHECK(plain.stream && plain.num_predict == -1 && plain.stops.empty());
  CHECK(plain.sampling.temp == 0.8f && plain.sampling.top_k == 40 && plain.sampling.top_p == 0.9f && plain.sampling.min_p == 0.0f);
  CHECK(plain.sampling.penalty_repeat == 1.0f && plain.sampling.penalty_last_n == 64 && plain.sampling.seed == LLAMA_DEFAULT_SEED);

  const Question set = chat(R"(,"options":{"num_predict":7,"temperature":0,"top_p":0.5,"top_k":3,"min_p":0.1,"seed":42,"repeat_penalty":1.2,"stop":["x",""],"num_ctx":9,"unknown":[1]})");
  CHECK(set.num_predict == 7 && set.stops == std::vector<std::string>{"x"});
  CHECK(set.sampling.temp == 0.0f && set.sampling.top_p == 0.5f && set.sampling.top_k == 3 && set.sampling.min_p == 0.1f);
  CHECK(set.sampling.seed == 42 && set.sampling.penalty_repeat == 1.2f);
}

static void refuses_what_it_cannot_do() {
  const std::string message = R"({"messages":[{"role":"user","content":"Hi"}],)";
  for (const char* field :
       {R"("options":5)", R"("options":{"temperature":"hot"})", R"("options":{"num_predict":1.5})", R"("options":{"stop":"x"})", R"("options":{"stop":[1]})",
        R"("options":{"top_k":true})", R"("options":{"seed":1e300})", R"("options":{"repeat_penalty":0})", R"("options":{"repeat_penalty":1e-30})",
        R"("options":{"repeat_penalty":1e30})", R"("think":5)", R"("format":"xml")", R"("format":[])", R"("format":{"type":"nonsense"})", R"("stream":"yes")",
        R"("model":5)", R"("tools":{})", R"("tools":[5])", R"("tools":[{"function":{}}])", R"("tools":[{"function":{"name":"a","parameters":[]}}])"})
    CHECK(refused_body(true, message + field + "}"));
  for (const char* body : {"{}", R"({"messages":[]})", R"({"messages":{}})", R"({"messages":[5]})", R"({"messages":[{}]})", R"({"messages":[{"role":5}]})",
                           R"({"messages":[{"role":"user","content":[]}]})", R"({"messages":[{"role":"user","content":"x","images":["aa"]}]})",
                           R"({"messages":[{"role":"assistant","tool_calls":5}]})", R"({"messages":[{"role":"assistant","tool_calls":[5]}]})",
                           R"({"messages":[{"role":"assistant","tool_calls":[{"function":{"name":"a","arguments":"{"}}]}]})"})
    CHECK(refused_body(true, body));
  for (const char* body : {"{}", R"({"prompt":""})", R"({"prompt":5})", R"({"prompt":"x","images":["aa"]})", R"({"prompt":"x","raw":true})",
                           R"({"prompt":"x","context":[1]})"})
    CHECK(refused_body(false, body));
  CHECK(!refused_body(true, message + R"("images":null,"options":null,"format":null,"think":null,"tools":null,"keep_alive":"5m"})"));
  CHECK(!refused_body(false, R"({"prompt":"x","images":[],"raw":false})"));
}

// The same for every chat template in the pinned source. What a model would write is taken from the template itself: the message is
// rendered as one of the past, and the part of it that the parser understands is found by trying.
class Format {
 public:
  Format(const std::string& source) : templates_(common_chat_templates_init(nullptr, source)), question_(question("")), session_(open(question_)) {}

  // What the model writes to say `message`, whose last word is `last`. Empty: not found.
  std::string written(const json& message, const std::string& last, const std::function<bool(const common_chat_msg&)>& right) const {
    const std::string after = render(message);
    const size_t from = begin_of_answer(after);
    const size_t anchor = after.rfind(last);
    if (anchor == std::string::npos || anchor < from) return "";
    // The prompt may have begun a thought that the message of the past does not have.
    std::vector<std::string> begins = {""};
    for (const std::string& end : session_.thinking_end_tags()) for (const char* blank : {"", "\n", "\n\n"}) begins.push_back(end + blank);
    for (const std::string& begin : begins) {
      for (size_t start = from > 40 ? from - 40 : 0; start <= anchor; ++start) {
        if (!parse(begin + after.substr(start, anchor - start), true, [](const common_chat_msg& m) { return !m.empty(); }) && start != anchor) continue;
        for (size_t end = anchor + last.size(); end <= std::min(after.size(), anchor + last.size() + 120); ++end) {
          const std::string text = begin + after.substr(start, end - start);
          if (!parse(text, false, right)) continue;
          // Up to the end of what belongs to it: one more character must not be understood as something else.
          std::string longest = text;
          for (size_t more = end + 1; more <= std::min(after.size(), end + 60); ++more) {
            const std::string longer = begin + after.substr(start, more - start);
            if (parse(longer, false, right) && complete(longer)) longest = longer;
          }
          if (complete(longest)) return before_stop(longest);
        }
      }
    }
    return "";
  }

  // `text` with one of these added at the first place where the parser takes it. For templates that leave thoughts of the past out.
  std::string with(const std::string& text, const std::vector<std::string>& additions, const std::function<bool(const common_chat_msg&)>& right) const {
    for (const std::string& addition : additions) {
      for (size_t at = 0; at < text.size(); ++at) {
        const std::string longer = text.substr(0, at) + addition + text.substr(at);
        if (parse(longer, false, right) && complete(longer)) return longer;
      }
    }
    return "";
  }

  // What the template writes for it up to a little behind `last`.
  std::string raw(const json& message, const std::string& last) const {
    const std::string after = render(message);
    const size_t from = begin_of_answer(after);
    return after.substr(from, after.rfind(last) + last.size() + 2 - from);
  }
  // How a thought is written. The prompt may have begun it.
  std::string thought_start() const { return contains(session_.generation_prompt(), trim(session_.thinking_start_tag())) ? "" : session_.thinking_start_tag(); }
  std::vector<std::string> thoughts(const std::string& text) const {
    std::vector<std::string> all = {text};
    for (const std::string& end : session_.thinking_end_tags()) all.push_back(session_.thinking_start_tag() + text + end);
    return all;
  }
  // The message as one of the past, with what is before it. Empty: the template refuses it.
  std::string render(const json& message) const {
    json messages = json::array({{{"role", "user"}, {"content", "Hi"}}});
    if (!message.is_null()) messages.push_back(message);
    Question question = read_question(true, json::parse("{\"messages\":" + messages.dump() + TOOLS + "}"));
    question.inputs.add_generation_prompt = false;
    try {
      return open(question).prompt().str();
    } catch (const std::exception&) {
      return "";
    }
  }

  Told tell(const std::string& text, bool stream, const std::string& end = "") const {
    return ::tell(question(stream ? "" : ",\"stream\":false"), text, 1, templates_.get(), end);
  }
  // The texts of the control tokens that the parser asks to see and that end an answer.
  std::vector<std::string> ends() const {
    static const std::set<std::string> known = {"<|END_OF_TURN_TOKEN|>", "<|END_RESPONSE|>", "<｜end▁of▁sentence｜>", "<|role_end|>", "<|message_sep|>", "<|end_of_msg|>", "<|im_end|>", "<|end|>",
                                                "<|eot_id|>", "<|eom_id|>", "<|eot|>", "<|eom|>", "<|return|>", "<|call|>", "<|calls|>", "<|flush|>",
                                                "<end_of_turn>", "<turn|>", "<|endoftext|>", "<|end_of_text|>", "</s>"};
    std::vector<std::string> found;
    for (const std::string& token : common_chat_templates_apply(templates_.get(), question_.inputs).preserved_tokens) if (known.count(token)) found.push_back(token);
    return found;
  }
  const common_chat_session& session() const { return session_; }

 private:
  std::string before_stop(std::string text) const {
    for (const std::string& stop : question_.stops) text = text.substr(0, text.find(stop));
    return text;
  }
  static Question question(const std::string& fields) { return chat(fields + TOOLS); }
  common_chat_session open(Question& question) const { return open_session(templates_.get(), nullptr, question); }

  static std::string trim(const std::string& text) {
    const size_t first = text.find_first_not_of(" \n");
    return first == std::string::npos ? "" : text.substr(first, text.find_last_not_of(" \n") + 1 - first);
  }
  size_t begin_of_answer(const std::string& rendered) const {
    const std::string before = render(nullptr);
    size_t from = 0;
    while (from < std::min(before.size(), rendered.size()) && before[from] == rendered[from]) ++from;
    return from;
  }
  bool parse(const std::string& text, bool partial, const std::function<bool(const common_chat_msg&)>& right) const {
    common_chat_parser_params params;
    params.format = session_.format();
    params.generation_prompt = common_chat_input(session_.generation_prompt());
    try {
      return right(common_chat_peg_parse(session_.parser(), common_chat_input(text), partial, params));
    } catch (const std::exception&) {
      return false;
    }
  }
  // Nothing is missing at the end, and nothing is left over.
  bool complete(const std::string& text) const {
    common_peg_parse_context context(session_.generation_prompt() + text);
    const auto result = session_.parser().parse(context);
    return result.end == context.input.size();
  }

  common_chat_templates_ptr templates_;
  Question question_;
  common_chat_session session_;
};

static json weather(const std::string& city) { return {{"id", "abcdefgh" + city.substr(0, 1)}, {"function", {{"name", "weather"}, {"arguments", {{"city", city}}}}}}; }

// Templates that a case cannot be made for, and why. A new name, or one that is gone, is an error: then look at it.
using Names = std::set<std::string>;
static const std::map<std::string, Names> NOT_TESTED = {
    {"llama.cpp makes no parser for it",
     {"MiniMaxAI-MiniMax-Music3-tts", "Zyphra-ZONOS3-Mini-tts", "hexgrad-Kokoro-82M-tts", "n4ze3m-tiny-voca-tts"}},
    {"no plain text found",
     {"Apriel-1.6-15b-Thinker-fixed", "gradium-Phonon-tts"}},
    {"no text before a call found",
     {"Cohere2MoE", "CohereForAI-c4ai-command-r-plus-tool_use", "CohereForAI-c4ai-command-r7b-12-2024-tool_use",
      "llm-jp-llm-jp-4.1-8b-thinking", "meetkai-functionary-medium-v3.2", "muse-glimmer", "openai-gpt-oss-120b"}},
    {"no thought before a call found",
     {"Apertus-8B-Instruct", "CohereForAI-c4ai-command-r-plus-tool_use", "GigaChat3-10B-A1.8B", "GigaChat3.1-10B-A1.8B",
      "MiMo-VL", "MiniMax-M1", "Mistral-Small-3.2-24B-Instruct-2506", "NousResearch-Hermes-2-Pro-Llama-3-8B-tool_use",
      "NousResearch-Hermes-3-Llama-3.1-8B-tool_use", "Qwen-Qwen2.5-7B-Instruct", "Qwen3-Coder",
      "fireworks-ai-llama-3-firefunction-v2", "ibm-granite-granite-4.0", "ibm-granite-granite-4.1",
      "meetkai-functionary-medium-v3.1", "meetkai-functionary-medium-v3.2", "meta-llama-Llama-3.1-8B-Instruct",
      "meta-llama-Llama-3.2-3B-Instruct", "meta-llama-Llama-3.3-70B-Instruct", "mistralai-Mistral-Nemo-Instruct-2407",
      "tencent-Hy3", "unsloth-Apriel-1.5"}},
    {"no two calls in one answer",
     {"GigaChat3-10B-A1.8B", "GigaChat3.1-10B-A1.8B", "meta-llama-Llama-3.1-8B-Instruct", "meta-llama-Llama-3.2-3B-Instruct",
      "meta-llama-Llama-3.3-70B-Instruct", "openai-gpt-oss-120b"}},
    {"the parser reads only the first of two calls, and the second comes as text",
     {"MiniMax-M1", "MiniMax-M2", "meetkai-functionary-medium-v3.2"}},
    {"the parser does not take the call that the template writes",
     {"Apriel-1.6-15b-Thinker-fixed", "upstage-Solar-Open-100B"}},
    {"the template writes no calls",
     {"HuggingFaceTB-SmolLM3-3B", "LFM2-8B-A1B", "LFM2.5-Instruct", "LGAI-EXAONE-EXAONE-Deep-32B", "Qwen3-ASR",
      "deepseek-ai-DeepSeek-R1-Distill-Llama-8B", "google-gemma-2-2b-it", "google-translategemma-4b-it",
      "gradium-Phonon-tts", "ibm-granite-granite-3.3-2B-Instruct", "llama-cpp-rwkv-world", "microsoft-Phi-3.5-mini-instruct"}},
    {"thoughts are not told apart from the text",
     {"Apertus-8B-Instruct", "CohereForAI-c4ai-command-r-plus-tool_use", "GigaChat3-10B-A1.8B", "GigaChat3.1-10B-A1.8B",
      "LFM2-8B-A1B", "LFM2.5-Instruct", "MiMo-VL", "MiniMax-M1", "Mistral-Small-3.2-24B-Instruct-2506",
      "NousResearch-Hermes-2-Pro-Llama-3-8B-tool_use", "NousResearch-Hermes-3-Llama-3.1-8B-tool_use",
      "Qwen-Qwen2.5-7B-Instruct", "Qwen3-Coder", "fireworks-ai-llama-3-firefunction-v2", "google-gemma-2-2b-it",
      "google-translategemma-4b-it", "gradium-Phonon-tts", "ibm-granite-granite-4.0", "ibm-granite-granite-4.1",
      "meetkai-functionary-medium-v3.1", "meetkai-functionary-medium-v3.2", "meta-llama-Llama-3.1-8B-Instruct",
      "meta-llama-Llama-3.2-3B-Instruct", "meta-llama-Llama-3.3-70B-Instruct", "microsoft-Phi-3.5-mini-instruct",
      "mistralai-Mistral-Nemo-Instruct-2407", "muse-glimmer", "muse-glimmer-1.5", "muse-spark", "tencent-Hy3",
      "thinkingmachines-Inkling-2-Small", "unsloth-Apriel-1.5", "upstage-Solar-Open-100B"}},
};
// Good calls that come once more inside raw text. Allowed only where the format wraps all calls in one section and the rest cannot
// be cut off without knowing that format.
static const Names REPEATED = {"IFM-K2-Horizon", "OVHaiLLM-Olala-v1.0-mini"};

// Their parser takes the whole section for text if one call in it is to an unknown tool. So the good call is shown, not called.
static const Names ONLY_SHOWN = {"swiss-ai-Apertus-v1.5"};

static void no_format_loses_a_word_or_a_call() {
  std::map<std::string, Names> not_tested;
  std::map<std::string, int> tested, wrong;
  Names repeated;
  const auto trimmed = [](const std::string& text) {
    const size_t first = text.find_first_not_of(" \n");
    return first == std::string::npos ? "" : text.substr(first, text.find_last_not_of(" \n") + 1 - first);
  };
  const auto same = [](const Told& a, const Told& b) { return a.content == b.content && a.thinking == b.thinking && a.tool_calls == b.tool_calls; };
  // What a message must be: the cities of its calls, its content and its thought.
  const auto says = [&](const std::vector<std::string>& calls, const std::string& content, const std::string& thought) {
    return [=](const common_chat_msg& m) {
      std::vector<std::string> found;
      for (const auto& call : m.tool_calls) {
        const json arguments = json::parse(call.arguments, nullptr, false);
        found.push_back(call.name == "weather" && arguments.is_object() ? arguments.value("city", "") : "");
      }
      return found == calls && trimmed(m.content) == content && trimmed(m.reasoning_content) == thought;
    };
  };

  for (const auto& file : std::filesystem::directory_iterator(TEMPLATES)) {
    if (file.path().extension() != ".jinja") continue;
    const std::string name = file.path().stem().string();
    std::stringstream source;
    source << std::ifstream(file.path()).rdbuf();
    std::optional<Format> format;
    try {
      format.emplace(source.str());
    } catch (const std::exception&) {
      not_tested["llama.cpp makes no parser for it"].insert(name);
      continue;
    }

    const std::vector<std::string> ends = format->ends();
    // `calls`: exactly these. `words`: all of them are in the content; `exactly`: and nothing else.
    const auto check = [&](const std::string& test, const std::string& text, const std::vector<std::string>& calls, const std::vector<std::string>& words, bool exactly = false) {
      const Told streamed = format->tell(text, true), whole = format->tell(text, false);
      std::vector<std::string> cities;
      for (const json& call : streamed.tool_calls) {
        // Some formats take any name. Then the call to an unknown tool is a call, and the Host decides.
        if (contains(test, "unknown") && call["function"]["name"] == "wether") continue;
        cities.push_back(call["function"]["arguments"].value("city", ""));
      }
      bool good = cities == calls && (!words.empty() || trimmed(streamed.content).empty()) && (!exactly || trimmed(streamed.content) == words[0]);
      const std::string shown = streamed.content + (contains(test, "unknown") ? streamed.tool_calls.dump() : "");
      for (const std::string& word : words) good = good && contains(shown, word);
      good = good && same(whole, streamed);
      for (const std::string& city : calls) if (cities == calls && contains(streamed.content, city)) repeated.insert(name);
      const auto show = [&](const std::string& end, const Told& told) {
        std::printf("%s, %s%s\n  told     %s\n  content  %s\n  thinking %s\n  calls    %s\n", name.c_str(), test.c_str(), end.c_str(), json(text).dump().c_str(), json(told.content).dump().c_str(),
                    json(told.thinking).dump().c_str(), told.tool_calls.dump().c_str());
      };
      ++tested[test];
      if (!good) {
        ++wrong[test];
        show("", streamed);
        show(", whole", whole);
      }
      // The token that ends the answer changes nothing.
      for (const std::string& end : ends) {
        ++tested[test + " + end"];
        bool right = true;
        for (const bool stream : {true, false}) {
          const Told told = format->tell(text, stream, end);
          if (same(told, streamed)) continue;
          right = false;
          show(" + " + end + (stream ? "" : ", whole"), told);
        }
        if (!right) ++wrong[test + " + end"];
      }
    };
    const auto find = [&](json message, const std::string& last, const std::function<bool(const common_chat_msg&)>& right) {
      message["role"] = "assistant";
      if (!message.contains("content")) message["content"] = "";
      std::string text = format->written(message, last, right);
      // The token that ends the answer is given on its own.
      for (const std::string& end : ends) if (text.size() >= end.size() && text.compare(text.size() - end.size(), end.size(), end) == 0) text.resize(text.size() - end.size());
      return text;
    };
    const auto until = [](const std::string& text, const std::string& word) { return text.substr(0, text.rfind(word) + 2); };

    const std::string start = format->thought_start();
    if (contains(format->tell(start + "Hm so", true).thinking, "Hm so")) check("start of a thought", start + "\n", {}, {});
    else not_tested["thoughts are not told apart from the text"].insert(name);

    const std::string plain = find({{"content", "It is sunny"}}, "sunny", says({}, "It is sunny", ""));
    if (plain.empty()) not_tested["no plain text found"].insert(name);
    else check("plain text", plain, {}, {"It is sunny"}, true);
    // The same characters as the end, but written by the model. Without token numbers a parser that looks for them cannot tell.
    for (const std::string& end : ends)
      if (!plain.empty() && contains(format->tell(plain + end, true).content, end)) check("the end as text", plain + end, {}, {"It is sunny" + end}, true);

    const json one_call = {{"role", "assistant"}, {"content", ""}, {"tool_calls", {weather("Oslo")}}};
    if (!contains(format->render(one_call), "Oslo")) {
      not_tested["the template writes no calls"].insert(name);
      continue;
    }
    // As the template writes it, understood or not.
    const std::string raw = format->raw(one_call, "Oslo");
    const Told any = format->tell(raw, true), any_whole = format->tell(raw, false);
    ++tested["call as it is written"];
    if (!contains(any.content + any.thinking + any.tool_calls.dump(), "Oslo") || any.content != any_whole.content || any.tool_calls != any_whole.tool_calls) {
      ++wrong["call as it is written"];
      std::printf("%s loses %s\n", name.c_str(), json(raw).dump().c_str());
    }

    const std::string one = find(one_call, "Oslo", says({"Oslo"}, "", ""));
    if (one.empty()) {
      not_tested["the parser does not take the call that the template writes"].insert(name);
      continue;
    }
    check("one good call", one, {"Oslo"}, {});
    check("good call, text", one + "\nIt is sunny.", {"Oslo"}, {"It is sunny."}, true);
    std::string unknown = one;
    for (size_t at = 0; (at = unknown.find("weather", at)) != std::string::npos;) unknown.replace(at, 7, "wether");
    check("unknown tool", unknown, {}, {"wether", "Oslo"});

    const std::string two = find({{"tool_calls", {weather("Oslo"), weather("Rome")}}}, "Rome", says({"Oslo", "Rome"}, "", ""));
    if (two.empty()) {
      const json two_calls = {{"role", "assistant"}, {"content", ""}, {"tool_calls", {weather("Oslo"), weather("Rome")}}};
      const bool writes = contains(format->render(two_calls), "Rome");
      not_tested[writes ? "the parser reads only the first of two calls, and the second comes as text" : "no two calls in one answer"].insert(name);
    } else {
      check("two good calls", two, {"Oslo", "Rome"}, {});
      std::string then_unknown = two;
      for (size_t at = two.find("weather", two.find("Oslo")); (at = then_unknown.find("weather", at)) != std::string::npos;) then_unknown.replace(at, 7, "wether");
      if (ONLY_SHOWN.count(name)) check("good call, unknown tool", then_unknown, {}, {"Oslo", "wether", "Rome"});
      else check("good call, unknown tool", then_unknown, {"Oslo"}, {"wether", "Rome"});
      check("good call, cut call", until(two, "Rome"), {"Oslo"}, {"Ro"});
      check("good call, cut name", two.substr(0, two.rfind("weather") + 4), {"Oslo"}, {"weat"});
    }

    std::string after_text = find({{"content", "Let me look"}, {"tool_calls", {weather("Oslo")}}}, "Oslo", says({"Oslo"}, "Let me look", ""));
    if (after_text.empty()) after_text = format->with(one, {"Let me look", "Let me look\n"}, says({"Oslo"}, "Let me look", ""));
    if (after_text.empty()) not_tested["no text before a call found"].insert(name);
    else check("text, cut call", until(after_text, "Oslo"), {}, {"Let me look", "Os"});

    std::string after_thought = find({{"thinking", "Hm so"}, {"tool_calls", {weather("Oslo")}}}, "Oslo", says({"Oslo"}, "", "Hm so"));
    if (after_thought.empty()) after_thought = format->with(one, format->thoughts("Hm so"), says({"Oslo"}, "", "Hm so"));
    if (after_thought.empty()) not_tested["no thought before a call found"].insert(name);
    else check("thought, cut call", until(after_thought, "Oslo"), {}, {"Os"});
  }

  for (const auto& [test, count] : tested) std::printf("%-22s %d templates, %d wrong\n", test.c_str(), count, wrong[test]);
  CHECK(tested["plain text"] > 80 && tested["one good call"] > 70);
  for (const auto& [test, count] : wrong) CHECK(count == 0);
  for (const std::string& name : repeated) if (!REPEATED.count(name)) std::printf("repeats a good call: %s\n", name.c_str());
  CHECK(repeated == REPEATED);
  CHECK(not_tested == NOT_TESTED);
  if (not_tested == NOT_TESTED) return;
  for (const auto& [why, names] : not_tested) {
    std::printf("    {\"%s\",\n     {", why.c_str());
    for (const std::string& name : names) std::printf("\"%s\", ", name.c_str());
    std::printf("}},\n");
  }
}

// The tiny model's template has no tools, so that what llama.cpp prints about their patterns is checked here.
static void the_log_holds_only_what_is_written_to_it() {
  std::fflush(stdout);
  const int old_out = dup(STDOUT_FILENO), old_err = dup(STDERR_FILENO);
  std::FILE* const log = std::tmpfile();
  dup2(fileno(log), STDERR_FILENO);
  const bool opened = open_journal();
  write_journal("ours\n");
  for (const char* pattern : {"SECRET", "^(?=SECRET)$"}) {
    const std::string schema = R"({"type":"object","properties":{"a":{"type":"string","pattern":")" + std::string(pattern) + R"("}},"required":["a"]})";
    Question tools = chat(R"(,"tools":[{"type":"function","function":{"name":"f","parameters":)" + schema + "}}]");
    open_session(templates(), nullptr, tools);
    Question format = chat(",\"format\":" + schema);
    open_session(templates(), nullptr, format);
  }
  std::printf("SECRET\n");
  std::fflush(stdout);
  // What ggml says before it ends the program.
  const ggml_abort_callback_t on_abort = ggml_set_abort_callback(nullptr);
  if (on_abort) on_abort("file.c:1: gone");
  dup2(old_out, STDOUT_FILENO);
  dup2(old_err, STDERR_FILENO);
  std::rewind(log);
  char text[4096];
  const std::string written(text, std::fread(text, 1, sizeof text, log));
  std::fclose(log);
  CHECK(opened && on_abort);
  CHECK(!contains(written, "SECRET"));
  CHECK(written == "ours\nfile.c:1: gone\n");
}

int main() {
  common_log_set_verbosity_thold(-1);  // as the program does; a parser says a lot about texts it does not take
  only_whole_characters_come_out();
  umlauts_and_emoji_survive_the_stream();
  stop_words_end_the_answer();
  a_format_becomes_a_grammar();
  a_format_holds_for_a_template_that_knows_none();
  thinking_is_passed_on_to_the_template();
  thoughts_come_apart_from_the_answer();
  tool_calls_have_arguments_as_an_object();
  a_tool_call_that_cannot_be_read_is_shown_as_text();
  a_control_token_after_a_broken_character_keeps_its_number();
  without_streaming_one_part_holds_everything();
  earlier_tool_calls_and_results_reach_the_template();
  text_of_messages_is_marked_as_input();
  a_prompt_is_one_user_message();
  options_are_those_of_ollama();
  refuses_what_it_cannot_do();
  no_format_loses_a_word_or_a_call();
  the_log_holds_only_what_is_written_to_it();
  return result();
}
