#include "question.h"

#include <algorithm>
#include <cmath>
#include <limits>

#include "json-schema-to-grammar.h"

static constexpr double MAX_WHOLE = 9007199254740992;  // the largest number up to which JavaScript counts exactly

[[noreturn]] static void refuse(const std::string& message) {
  throw EngineError(ErrorCode::bad_request, message);
}

// The value of a field, or null if it is missing or null: both mean "not given".
static const json* given(const json& object, const char* name) {
  const auto found = object.find(name);
  return found == object.end() || found->is_null() ? nullptr : &*found;
}

static std::string text_or_empty(const json& object, const char* name) {
  const json* value = given(object, name);
  if (!value) return "";
  if (!value->is_string()) refuse(std::string("\"") + name + "\" must be a text.");
  return value->get<std::string>();
}

static void read_number(const json& options, const char* name, float& into) {
  const json* value = given(options, name);
  if (!value) return;
  if (!value->is_number()) refuse(std::string("The option \"") + name + "\" must be a number.");
  into = value->get<float>();
}

static std::optional<int64_t> whole_number(const json& options, const char* name) {
  const json* value = given(options, name);
  if (!value) return std::nullopt;
  const double number = value->is_number() ? value->get<double>() : std::nan("");
  if (number != std::floor(number) || std::abs(number) > MAX_WHOLE)
    refuse(std::string("The option \"") + name + "\" must be a whole number.");
  return static_cast<int64_t>(number);
}

static int to_int(int64_t number) {
  return static_cast<int>(std::clamp<int64_t>(number, std::numeric_limits<int>::min(), std::numeric_limits<int>::max()));
}

static void read_options(const json& body, Question& question) {
  common_params_sampling& sampling = question.sampling;
  // Ollama's defaults where llama.cpp has others. Its remaining ones are the same: temperature 0.8, top_k 40, a random seed.
  sampling.top_p = 0.9f;
  sampling.min_p = 0.0f;
  sampling.penalty_repeat = 1.0f;
  sampling.no_perf = true;

  const json* options = given(body, "options");
  if (!options) return;
  if (!options->is_object()) refuse("\"options\" must be an object.");
  read_number(*options, "temperature", sampling.temp);
  read_number(*options, "top_p", sampling.top_p);
  read_number(*options, "min_p", sampling.min_p);
  read_number(*options, "repeat_penalty", sampling.penalty_repeat);
  sampling.temp = std::max(sampling.temp, 0.0f);
  // Outside of this the values of the words overflow, which llama.cpp does not check.
  if (sampling.penalty_repeat < 0.01f || sampling.penalty_repeat > 100.0f) refuse("The option \"repeat_penalty\" must be from 0.01 to 100.");
  if (const auto top_k = whole_number(*options, "top_k")) sampling.top_k = to_int(*top_k);
  if (const auto seed = whole_number(*options, "seed")) sampling.seed = static_cast<uint32_t>(*seed);  // -1 is random in both
  if (const auto most = whole_number(*options, "num_predict")) question.num_predict = to_int(*most);
  if (const json* stop = given(*options, "stop")) {
    if (!stop->is_array()) refuse("The option \"stop\" must be a list of texts.");
    for (const json& word : *stop) {
      if (!word.is_string()) refuse("The option \"stop\" must be a list of texts.");
      if (!word.get_ref<const std::string&>().empty()) question.stops.push_back(word.get<std::string>());
    }
  }
}

static void refuse_images(const json& object) {
  const json* images = given(object, "images");
  if (images && !(images->is_array() && images->empty())) refuse("The engine cannot read images.");
}

static common_chat_tool_call read_tool_call(const json& call) {
  const json* function = call.is_object() ? given(call, "function") : nullptr;
  if (!function || !function->is_object()) refuse("Every entry of \"tool_calls\" must have a \"function\".");
  const json* arguments = given(*function, "arguments");
  if (arguments && !arguments->is_object()) refuse("The \"arguments\" of a tool call must be an object.");
  return {text_or_empty(*function, "name"), arguments ? arguments->dump() : "{}", text_or_empty(call, "id")};
}

static common_chat_msg read_message(const json& message) {
  if (!message.is_object()) refuse("Every message must be an object.");
  refuse_images(message);
  common_chat_msg result;
  result.role = text_or_empty(message, "role");
  if (result.role.empty()) refuse("Every message needs a \"role\".");
  result.content = text_or_empty(message, "content");
  result.reasoning_content = text_or_empty(message, "thinking");
  result.tool_name = text_or_empty(message, "tool_name");
  result.tool_call_id = text_or_empty(message, "tool_call_id");
  if (const json* calls = given(message, "tool_calls")) {
    if (!calls->is_array()) refuse("\"tool_calls\" must be a list.");
    for (const json& call : *calls) result.tool_calls.push_back(read_tool_call(call));
  }
  return result;
}

static void read_messages(const json& body, common_chat_templates_inputs& inputs) {
  const json* messages = given(body, "messages");
  if (!messages || !messages->is_array() || messages->empty()) refuse("\"messages\" must be a list that is not empty.");
  for (const json& message : *messages) inputs.messages.push_back(read_message(message));
}

static void read_prompt(const json& body, common_chat_templates_inputs& inputs) {
  // These change what the model reads. Ignoring them would answer another question.
  for (const char* name : {"raw", "suffix", "template", "context"}) {
    const json* value = given(body, name);
    if (value && *value != false && *value != "") refuse(std::string("The engine does not support \"") + name + "\".");
  }
  refuse_images(body);
  common_chat_msg message;
  message.content = text_or_empty(body, "system");
  if (!message.content.empty()) {
    message.role = "system";
    inputs.messages.push_back(message);
  }
  message.role = "user";
  message.content = text_or_empty(body, "prompt");
  if (message.content.empty()) refuse("\"prompt\" must be a text that is not empty.");
  inputs.messages.push_back(message);
}

static void read_tools(const json& body, common_chat_templates_inputs& inputs) {
  const json* tools = given(body, "tools");
  if (!tools) return;
  if (!tools->is_array()) refuse("\"tools\" must be a list.");
  for (const json& tool : *tools) {
    const json* function = tool.is_object() ? given(tool, "function") : nullptr;
    if (!function || !function->is_object()) refuse("Every tool must have a \"function\".");
    const json* parameters = given(*function, "parameters");
    if (parameters && !parameters->is_object()) refuse("The \"parameters\" of a tool must be an object.");
    common_chat_tool result;
    result.name = text_or_empty(*function, "name");
    if (result.name.empty()) refuse("Every tool needs a \"name\".");
    result.description = text_or_empty(*function, "description");
    result.parameters = parameters ? parameters->dump() : "{}";
    inputs.tools.push_back(result);
  }
  inputs.parallel_tool_calls = true;
}

static void read_format(const json& body, common_chat_templates_inputs& inputs) {
  const json* format = given(body, "format");
  if (!format || *format == "") return;
  if (*format == "json") inputs.json_schema = R"({"type":"object"})";
  else if (format->is_object()) inputs.json_schema = format->dump();
  else refuse("\"format\" must be \"json\" or a JSON schema.");
}

static void read_think(const json& body, common_chat_templates_inputs& inputs) {
  const json* think = given(body, "think");
  if (!think) return;
  if (think->is_boolean()) {
    inputs.enable_thinking = think->get<bool>();
  } else if (think->is_string() && *think != "") {
    inputs.enable_thinking = *think != "none";
    inputs.chat_template_kwargs["reasoning_effort"] = think->dump();
  } else {
    refuse("\"think\" must be true, false or the name of a level.");
  }
}

Question read_question(bool chat, const json& body) {
  Question question;
  question.model = text_or_empty(body, "model");
  if (const json* stream = given(body, "stream")) {
    if (!stream->is_boolean()) refuse("\"stream\" must be true or false.");
    question.stream = stream->get<bool>();
  }
  question.inputs.reasoning_format = COMMON_REASONING_FORMAT_DEEPSEEK;  // thoughts apart from the answer
  if (chat) read_messages(body, question.inputs);
  else read_prompt(body, question.inputs);
  read_tools(body, question.inputs);
  read_format(body, question.inputs);
  read_think(body, question.inputs);
  read_options(body, question);
  return question;
}

common_chat_session open_session(const common_chat_templates* templates, const llama_vocab* vocab, Question& question) {
  try {
    common_chat_session session(templates, vocab, question.inputs);
    session.apply_sampling(question.sampling);
    if (!question.inputs.json_schema.empty() && session.grammar().empty()) {
      // This template has no place for a format, so it holds for the whole answer.
      question.sampling.grammar = {COMMON_GRAMMAR_TYPE_USER, json_schema_to_grammar(common_json::parse(question.inputs.json_schema))};
      question.sampling.grammar_lazy = false;
    }
    if (vocab && question.sampling.grammar_lazy && !session.thinking_start_tag().empty()) {
      // Keeps the grammar of the tools away from a call that the model only thinks about.
      question.sampling.reasoning_budget_start = common_tokenize(vocab, session.thinking_start_tag(), false, true);
      for (const std::string& end : session.thinking_end_tags())
        question.sampling.reasoning_budget_end.push_back(common_tokenize(vocab, end, false, true));
    }
    const auto& stops = session.additional_stops();
    question.stops.insert(question.stops.end(), stops.begin(), stops.end());
    return session;
  } catch (const std::bad_alloc&) {
    throw;
  } catch (const std::exception& error) {
    refuse(std::string("The model's chat template cannot take this request: ") + error.what());
  }
}

std::vector<llama_token> prompt_tokens(const llama_vocab* vocab, const common_chat_prompt& prompt) {
  std::vector<llama_token> tokens;
  // The template code of llama.cpp took the first token off the text for such a vocabulary.
  if (llama_vocab_get_add_bos(vocab)) tokens.push_back(llama_vocab_bos(vocab));
  for (const common_chat_prompt_part& part : prompt.parts) {
    const auto more = common_tokenize(vocab, part.text, /* add_special */ false, /* parse_special */ !part.is_input());
    tokens.insert(tokens.end(), more.begin(), more.end());
  }
  return tokens;
}

// Characters, and not bytes: a byte vocabulary writes each byte as one character, others write a blank as U+2581, and so a
// token has at least as many as the text it stands for. Blanks do not count, because some tokens swallow those beside them.
static size_t characters(const std::string& text) {
  return static_cast<size_t>(std::count_if(text.begin(), text.end(), [](char c) {
    return (static_cast<unsigned char>(c) & 0xC0) != 0x80 && c != ' ' && !(c >= '\t' && c <= '\r');
  }));
}

size_t longest_token(const llama_model* model) {
  // The kinds whose code in llama.cpp was read: each character ends up in some token. Others drop whole stretches of a text.
  char kind[16] = "";
  llama_model_meta_val_str(model, "tokenizer.ggml.model", kind, sizeof kind);
  const std::string name = kind;
  if (name != "gpt2" && name != "llama" && name != "gemma4") return 0;
  const llama_vocab* vocab = llama_model_get_vocab(model);

  // Every byte that a text can have must come back, and nothing may be rewritten: no case, accents, double blanks or variants.
  std::string probe = "a";
  for (int c = 0; c < 0x80; ++c) probe += static_cast<char>(c);
  probe += "  E\u0301 \u212A \uFF21 [\u200C <\u200C \u3000\u3000.";
  for (unsigned char last = 0x80; last <= 0xBF; ++last) (probe += "\xF4\x80\x80") += static_cast<char>(last);  // in no vocabulary as a whole
  std::string back;
  try {
    for (const llama_token token : common_tokenize(vocab, probe, false, false)) back += common_token_to_piece(vocab, token, true);
  } catch (const std::out_of_range&) {
    return 0;  // the vocabulary has no token for one of these
  }
  if (back != probe && back != " " + probe) return 0;

  size_t longest = 0;
  for (llama_token token = 0; token < llama_vocab_n_tokens(vocab); ++token)
    longest = std::max({longest, characters(llama_vocab_get_text(vocab, token)), characters(common_token_to_piece(vocab, token, true))});
  return longest;
}

size_t fewest_tokens(const llama_vocab* vocab, const common_chat_prompt& prompt, size_t longest) {
  size_t fewest = llama_vocab_get_add_bos(vocab) ? 1 : 0;
  if (longest == 0) return fewest;
  for (const common_chat_prompt_part& part : prompt.parts) fewest += (characters(part.text) + longest - 1) / longest;
  return fewest;
}
