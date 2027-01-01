// Checks of templates, options and the reading of answers, with fixed texts and no model.
#include <unistd.h>

#include "../answer.h"
#include "../journal.h"
#include "../question.h"

#include "check.h"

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

static Told tell(Question question, const std::string& text, size_t step = 1) {
  common_chat_session session = open_session(templates(), nullptr, question);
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
  take(answer.finish());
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
       }) {
    const Told streamed = tell(chat(TOOLS), c.told), whole = tell(chat(",\"stream\":false" + TOOLS), c.told);
    CHECK(streamed.content == c.content && streamed.tool_calls.size() == c.calls);
    CHECK(contains(streamed.thinking, "the weather") == c.thinking && !contains(streamed.thinking, "tool_call"));
    if (streamed.content != c.content) std::printf("  told: %s\n  content: %s\n", c.told.c_str(), streamed.content.c_str());
    CHECK(whole.parts == 1);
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
  the_log_holds_only_what_is_written_to_it();
  return result();
}
