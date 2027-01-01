// Checks of the runner with the tiny model, mostly of failures that the model itself never shows.
// Started by engine.test.mjs, which checks the model file first: runner-test <model.gguf>
#include "../runner.h"

#include <unistd.h>

#include <algorithm>
#include <cstdlib>
#include <fstream>
#include <sstream>

#include "gguf.h"

#include "check.h"

static std::string model_path;

// A runner whose calls into llama.cpp can be made to fail, and everything it said.
struct Bench {
  std::vector<json> events;
  int fail_at = -1;  // the number of the computation that fails, counted from 0
  int computed = 0;
  enum { code, exception, no_memory } failure = code;
  bool can_shorten = true;
  bool shorten_throws = false;
  std::optional<int64_t> free_memory;  // what the graphics chip is said to have
  Runner runner;

  Bench() : runner([this](const json& event) { events.push_back(event); }, calls()) {}

  ModelCalls calls() {
    ModelCalls calls = ModelCalls::real();
    calls.compute = [this, real = calls.compute](llama_context* context, llama_batch_ext* batch) {
      if (computed++ != fail_at) return real(context, batch);
      if (failure == exception) throw std::runtime_error("from llama.cpp");
      if (failure == no_memory) throw std::bad_alloc();
      return -3;
    };
    calls.shorten = [this, real = calls.shorten](llama_context* context, int slot, size_t from) {
      if (shorten_throws) throw std::runtime_error("from llama.cpp");
      return can_shorten && real(context, slot, from);
    };
    calls.measure = [this, real = calls.measure](const std::string& path, const llama_model_params& model, const llama_context_params& context) {
      auto rows = real(path, model, context);
      for (auto& row : rows) {
        if (free_memory && row.kind == common_memory_breakdown_row::DEVICE) row.free = *free_memory;
      }
      return rows;
    };
    return calls;
  }

  void line(const json& command) { runner.handle(parse_command(command.dump())); }
  void load(int slots, int ctx = 512, int batch = 64) {
    line({{"op", "load"}, {"model", "tiny"}, {"path", model_path}, {"ctx", ctx}, {"slots", slots}, {"batch", batch}});
  }
  void ask(const std::string& id, const std::string& prompt, int most = 8, const std::string& cls = "interactive") {
    line({{"op", "generate"}, {"id", id}, {"cls", cls}, {"kind", "generate"},
          {"body", {{"prompt", prompt}, {"options", {{"temperature", 0}, {"num_predict", most}}}}}});
  }
  void work() { while (runner.busy()) runner.step(); }

  json status() {
    line({{"op", "status"}});
    const json last = events.back();
    events.pop_back();
    return last;
  }
  std::string text(const std::string& id) const {
    std::string all;
    for (const json& event : events)
      if (event["event"] == "part" && event["id"] == id) all += event["data"]["response"].get<std::string>();
    return all;
  }
  // The event that ended a request, or null.
  json end(const std::string& id) const {
    for (const json& event : events)
      if (event.value("id", "") == id && (event["event"] != "part" || event["data"]["done"] == true)) return event;
    return nullptr;
  }
  bool answered(const std::string& id) const { const json e = end(id); return e.is_object() && e["event"] == "part"; }
  size_t position(const std::string& id) const {
    return std::find(events.begin(), events.end(), end(id)) - events.begin();
  }
};

static std::string temporary_file() {
  char path[] = "/tmp/bunny-engine-test-XXXXXX";
  close(mkstemp(path));
  return path;
}

static const std::string STORY = "Once upon a time there was a little girl who liked to play in the garden with her red ball";

static void a_failed_computation_ends_the_requests_and_nothing_else() {
  Bench plain;
  plain.load(1);
  plain.ask("a", STORY);
  plain.work();
  CHECK(plain.answered("a"));

  for (const int fail_at : {0, 1, 4}) {  // while reading, and while answering
    Bench bench;
    bench.load(2);
    bench.fail_at = fail_at;
    bench.ask("a", STORY);
    bench.ask("b", STORY);
    bench.ask("waits", STORY);
    bench.work();
    CHECK(bench.end("a")["event"] == "error" && bench.end("a")["code"] == "COMPUTE_FAILED");
    CHECK(bench.end("b")["event"] == "error");
    // The place was not free before; now it is, and its memory holds nothing wrong.
    CHECK(bench.answered("waits"));
    CHECK(bench.text("waits") == plain.text("a"));
    CHECK(bench.status()["running"] == 0);
    bench.ask("again", STORY);
    bench.work();
    CHECK(bench.text("again") == plain.text("a"));
  }
}

static void an_exception_while_computing_is_a_failed_computation() {
  for (const auto failure : {Bench::exception, Bench::no_memory}) {
    Bench bench;
    bench.load(1);
    bench.failure = failure;
    bench.fail_at = 3;
    bench.ask("a", STORY);
    bench.ask("waits", STORY);
    bench.work();
    CHECK(bench.end("a")["event"] == "error" && bench.end("a")["code"] == "COMPUTE_FAILED");
    CHECK(bench.answered("waits"));
  }
  // Also before the computation, when a request has just left the queue for its place.
  Bench bench;
  bench.load(1);
  bench.shorten_throws = true;
  bench.ask("a", STORY);
  for (int i = 0; i < 3; ++i) bench.runner.step();
  CHECK(bench.end("a")["code"] == "COMPUTE_FAILED");
  CHECK(bench.status()["running"] == 0);
  bench.shorten_throws = false;
  bench.ask("b", STORY);
  bench.work();
  CHECK(bench.answered("b"));
}

static void after_a_failed_load_there_is_no_model() {
  const json good = {{"op", "load"}, {"model", "tiny"}, {"path", model_path}, {"ctx", 512}, {"slots", 2}};
  const std::vector<std::pair<json, const char*>> wrong = {
      {{{"ctx", 0}}, "BAD_REQUEST"},        {{{"slots", 100}}, "BAD_REQUEST"}, {{{"batch", 1}}, "BAD_REQUEST"}, {{{"path", ""}}, "BAD_REQUEST"},
      {{{"ctx", 700000000}}, "NO_MEMORY"}, {{{"path", "/nowhere"}}, "LOAD_FAILED"}};
  for (const auto& [fields, code] : wrong) {
    json load = good;
    load.update(fields);
    Bench bench;
    bench.line(good);
    // While a request runs a load changes nothing, whatever is wrong with it.
    bench.ask("a", STORY);
    bench.line(load);
    CHECK(bench.events.back()["event"] == "error" && bench.events.back()["code"] == "BAD_REQUEST");
    CHECK(bench.status()["model"] == "tiny" && bench.status()["running"] == 1);
    bench.work();
    CHECK(bench.answered("a"));
    bench.line(load);
    CHECK(bench.events.back()["event"] == "error" && bench.events.back()["code"] == code);
    CHECK(bench.status()["model"].is_null());
  }
}

static void a_memory_that_cannot_be_shortened_is_read_again() {
  Bench bench;
  bench.load(1);
  bench.ask("a", STORY);
  bench.work();
  bench.ask("b", STORY);
  bench.work();
  CHECK(bench.status()["reused"] > 10);
  bench.can_shorten = false;
  bench.ask("c", STORY);
  bench.work();
  CHECK(bench.status()["reused"] == 0);
  CHECK(!bench.text("a").empty() && bench.text("b") == bench.text("a") && bench.text("c") == bench.text("a"));
}

static void a_model_that_does_not_fit_is_refused_before_it_is_loaded() {
  Bench bench;
  bench.load(1);
  bench.events.clear();
  bench.free_memory = 1 << 20;  // the weights alone are larger
  bench.load(1);
  CHECK(bench.events.size() == 1 && bench.events[0]["event"] == "error" && bench.events[0]["code"] == "NO_MEMORY");
  CHECK(bench.status()["model"].is_null());
  bench.free_memory.reset();
  bench.load(1);
  CHECK(bench.events.back()["event"] == "loaded");
}

static void waiting_requests_are_served_by_class() {
  Bench bench;
  bench.load(1);
  bench.ask("first", STORY, 8, "background");
  bench.runner.step();
  bench.ask("background", STORY, 8, "background");
  bench.ask("gone", STORY, 8, "background");
  bench.ask("interactive", STORY);
  CHECK(bench.status()["running"] == 4);
  bench.line({{"op", "cancel"}, {"id", "gone"}});
  CHECK(bench.end("gone")["event"] == "cancelled");
  bench.work();
  CHECK(bench.position("first") < bench.position("interactive"));
  CHECK(bench.position("interactive") < bench.position("background"));
  CHECK(bench.answered("background") && bench.text("gone").empty());
}

static void unloading_cancels_first() {
  Bench bench;
  bench.load(1);
  bench.ask("runs", STORY);
  bench.runner.step();
  bench.ask("waits", STORY);
  bench.line({{"op", "unload"}});
  CHECK(bench.end("runs")["event"] == "cancelled");
  CHECK(bench.end("waits")["event"] == "cancelled");
  CHECK(bench.events.back()["event"] == "unloaded");
  CHECK(!bench.runner.busy());
  CHECK(bench.status()["model"].is_null());
}

static void cancelling_keeps_exactly_what_was_read() {
  Bench bench;
  bench.load(1, 512, 8);
  bench.ask("a", STORY);
  bench.runner.step();
  bench.runner.step();
  bench.line({{"op", "cancel"}, {"id", "a"}});
  CHECK(!bench.runner.busy());
  bench.ask("b", STORY);
  bench.runner.step();
  CHECK(bench.status()["reused"] == 16);
  bench.work();

  Bench plain;
  plain.load(1);
  plain.ask("b", STORY);
  plain.work();
  CHECK(!plain.text("b").empty() && bench.text("b") == plain.text("b"));
}

static void a_place_left_in_the_middle_of_an_answer_can_be_used_again() {
  Bench plain;
  plain.load(1);
  plain.ask("a", STORY, 40);
  plain.work();
  for (const int parts : {1, 7}) {
    Bench bench;
    bench.load(1);
    bench.ask("a", STORY, 40);
    while (std::count_if(bench.events.begin(), bench.events.end(), [](const json& event) { return event["event"] == "part"; }) < parts) bench.runner.step();
    bench.line({{"op", "cancel"}, {"id", "a"}});
    CHECK(bench.end("a")["event"] == "cancelled");
    bench.ask("b", STORY, 40);
    bench.work();
    CHECK(bench.status()["reused"] > 10);
    CHECK(!plain.text("a").empty() && bench.text("b") == plain.text("a"));
  }
}

// A copy of the tiny model with other values beside the same weights.
static std::string changed_model(const std::function<void(gguf_context*)>& change) {
  gguf_context* const file = gguf_init_from_file(model_path.c_str(), {/* no_alloc */ true, nullptr});
  CHECK(file != nullptr);
  const size_t weights = gguf_get_data_offset(file);
  change(file);
  const std::string path = temporary_file();
  CHECK(gguf_write_to_file(file, path.c_str(), /* only_meta */ true));
  gguf_free(file);
  std::ifstream from(model_path, std::ios::binary);
  from.seekg(static_cast<std::streamoff>(weights));
  std::ofstream(path, std::ios::binary | std::ios::app) << from.rdbuf();
  return path;
}

static void the_next_turn_reads_only_what_is_new() {
  Bench bench;
  // This model puts a blank before every piece of a conversation, which models with a template do not do.
  const std::string path = changed_model([](gguf_context* file) { gguf_set_val_bool(file, "tokenizer.ggml.add_space_prefix", false); });
  bench.line({{"op", "load"}, {"model", "tiny"}, {"path", path}, {"ctx", 1024}, {"slots", 1}});
  unlink(path.c_str());
  CHECK(bench.events.back()["event"] == "loaded");
  const auto chat = [&](const std::string& id, const json& messages) {
    bench.line({{"op", "generate"}, {"id", id}, {"cls", "interactive"}, {"kind", "chat"},
                {"body", {{"messages", messages}, {"stream", false}, {"options", {{"temperature", 0}, {"num_predict", 24}}}}}});
    bench.work();
    return bench.end(id)["data"];
  };
  json messages = json::array({{{"role", "user"}, {"content", STORY}}});
  const json first = chat("first", messages);
  messages.push_back(first["message"]);
  messages.push_back({{"role", "user"}, {"content", "And then?"}});
  const json second = chat("second", messages);
  // The last token of the answer was told and never read.
  CHECK(first["eval_count"] == 24);
  CHECK(bench.status()["reused"] == first["prompt_eval_count"].get<int>() + 23);
  CHECK(second["prompt_eval_count"] > first["prompt_eval_count"].get<int>() + 24);
}

// The parser of this template asks to see the token that ends an answer, and has no use for it.
static void the_token_that_ends_an_answer_is_not_shown() {
  const std::string path = changed_model([](gguf_context* file) {
    std::stringstream source;
    source << std::ifstream(std::string(TEMPLATES) + "/OVHaiLLM-Olala-v1.0-mini.jinja").rdbuf();
    gguf_set_val_str(file, "tokenizer.chat_template", source.str().c_str());
    // A word that the model likes becomes that token, so that the model writes it.
    const int64_t key = gguf_find_key(file, "tokenizer.ggml.tokens"), kinds = gguf_find_key(file, "tokenizer.ggml.token_type");
    std::vector<std::string> tokens;
    for (size_t i = 0; i < gguf_get_arr_n(file, key); ++i) tokens.push_back(gguf_get_arr_str(file, key, i));
    const int32_t* const old = static_cast<const int32_t*>(gguf_get_arr_data(file, kinds));
    std::vector<int32_t> types(old, old + tokens.size());
    const size_t stop = std::find(tokens.begin(), tokens.end(), "▁Lily") - tokens.begin();
    CHECK(stop < tokens.size());
    tokens[stop] = "<|im_end|>";
    types[stop] = LLAMA_TOKEN_TYPE_CONTROL;
    std::vector<const char*> texts;
    for (const std::string& token : tokens) texts.push_back(token.c_str());
    gguf_set_arr_str(file, "tokenizer.ggml.tokens", texts.data(), texts.size());
    gguf_set_arr_data(file, "tokenizer.ggml.token_type", GGUF_TYPE_INT32, types.data(), types.size());
    gguf_set_val_u32(file, "tokenizer.ggml.eos_token_id", static_cast<uint32_t>(stop));
  });
  Bench bench;
  bench.line({{"op", "load"}, {"model", "tiny"}, {"path", path}, {"ctx", 2048}, {"slots", 1}});
  unlink(path.c_str());
  for (const bool stream : {true, false}) {
    const std::string id = stream ? "streamed" : "whole";
    bench.line({{"op", "generate"}, {"id", id}, {"cls", "interactive"}, {"kind", "generate"},
                {"body", {{"prompt", STORY}, {"stream", stream}, {"options", {{"temperature", 0}, {"num_predict", 200}}}}}});
    bench.work();
    std::string told;
    for (const json& event : bench.events)
      if (event["event"] == "part" && event["id"] == id) told += event["data"]["response"].get<std::string>() + event["data"].value("thinking", "");
    CHECK(bench.answered(id) && bench.end(id)["data"]["done_reason"] == "stop");
    CHECK(told.size() > 5 && told.find("<|") == std::string::npos);
  }
}

static void a_model_without_words_is_refused() {
  for (const char* kind : {"no_vocab", "none"}) {
    const std::string path = changed_model([&](gguf_context* file) {
      gguf_set_val_str(file, "tokenizer.ggml.model", kind);
      gguf_set_val_u32(file, "llama.vocab_size", 512);
    });
    Bench bench;
    bench.load(1);
    bench.line({{"op", "load"}, {"model", "mute"}, {"path", path}, {"ctx", 512}, {"slots", 1}});
    unlink(path.c_str());
    CHECK(bench.events.back()["event"] == "error" && bench.events.back()["code"] == "LOAD_FAILED");
    CHECK(bench.status()["model"].is_null());
    bench.load(1);
    CHECK(bench.events.back()["event"] == "loaded");
  }
}

// Only the words of a model, without the model: one token for each byte, as in GPT-2, Qwen and Llama 3, and a few longer ones.
static llama_model_ptr byte_vocabulary(const std::string& kind, const char* model_kind = "gpt2") {
  std::vector<std::string> tokens;
  int next = 256;
  for (int byte = 0; byte < 256; ++byte) {
    const bool shown = (byte >= 0x21 && byte <= 0x7E) || (byte >= 0xA1 && byte <= 0xAC) || byte >= 0xAE;
    json character = json::parse("\"\\u" + [&] { char hex[8]; std::snprintf(hex, sizeof hex, "%04x", shown ? byte : next++); return std::string(hex); }() + "\"");
    tokens.push_back(character);
  }
  const std::string space = tokens[' '];
  const std::vector<std::string> merges = {"a a", "aa aa", "aaaa aaaa", space + " " + space, space + space + " " + space + space};
  for (const std::string& merge : merges) {
    std::string merged = merge;
    merged.erase(merged.find(' '), 1);
    tokens.push_back(merged);
  }
  std::vector<int32_t> types(tokens.size(), LLAMA_TOKEN_TYPE_NORMAL);
  tokens.insert(tokens.end(), {"<mask>", "<dna>", "</dna>", "<oov>", "<|end|>"});
  types.insert(types.end(), {LLAMA_TOKEN_TYPE_USER_DEFINED, LLAMA_TOKEN_TYPE_NORMAL, LLAMA_TOKEN_TYPE_NORMAL, LLAMA_TOKEN_TYPE_NORMAL, LLAMA_TOKEN_TYPE_CONTROL});
  const auto strings = [](const std::vector<std::string>& from) {
    std::vector<const char*> pointers;
    for (const std::string& text : from) pointers.push_back(text.c_str());
    return pointers;
  };
  gguf_context* const file = gguf_init_empty();
  gguf_set_val_str(file, "general.architecture", "llama");
  gguf_set_val_str(file, "tokenizer.ggml.model", model_kind);
  gguf_set_val_str(file, "tokenizer.ggml.pre", kind.c_str());
  gguf_set_arr_str(file, "tokenizer.ggml.tokens", strings(tokens).data(), tokens.size());
  gguf_set_arr_str(file, "tokenizer.ggml.merges", strings(merges).data(), merges.size());
  gguf_set_arr_data(file, "tokenizer.ggml.token_type", GGUF_TYPE_INT32, types.data(), types.size());
  gguf_set_val_u32(file, "tokenizer.ggml.eos_token_id", static_cast<uint32_t>(tokens.size() - 1));
  gguf_set_val_u32(file, "tokenizer.ggml.unknown_token_id", static_cast<uint32_t>(tokens.size() - 1));
  const std::string path = temporary_file();
  gguf_write_to_file(file, path.c_str(), /* only_meta */ true);
  gguf_free(file);
  llama_model_params params = llama_model_default_params();
  params.vocab_only = true;
  llama_model_ptr model(llama_model_load_from_file(path.c_str(), params));
  unlink(path.c_str());
  return model;
}

static void a_text_that_fits_is_never_called_too_long() {
  llama_model_params params = llama_model_default_params();
  params.vocab_only = true;
  const llama_model_ptr tiny(llama_model_load_from_file(model_path.c_str(), params));
  // In the second kind the token <mask> swallows the blanks before it.
  const llama_model_ptr bytes = byte_vocabulary("qwen2"), swallows = byte_vocabulary("jina-v2-de"), lowered = byte_vocabulary("soprano");
  CHECK(tiny && bytes && swallows && lowered);
  if (!tiny || !bytes || !swallows || !lowered) return;
  // This kind changes the text before it cuts it, so that nothing is certain.
  CHECK(longest_token(lowered.get()) == 0);
  // This one drops all blanks beside <dna>, those of Unicode too, and cuts as GPT-2 does otherwise.
  const llama_model_ptr dna = byte_vocabulary("qwen2", "hybriddna");
  CHECK(dna && longest_token(dna.get()) == 0);
  if (dna) {
    std::string blanks;
    for (int i = 0; i < 5000; ++i) blanks += "\u3000";
    common_chat_prompt prompt;
    prompt.append("<dna>" + blanks + "</dna>", COMMON_CHAT_MARK_INPUT);
    const llama_vocab* vocab = llama_model_get_vocab(dna.get());
    CHECK(fewest_tokens(vocab, prompt, longest_token(dna.get())) <= prompt_tokens(vocab, prompt).size());
  }

  for (const llama_model* model : {tiny.get(), bytes.get(), swallows.get()}) {
    const llama_vocab* vocab = llama_model_get_vocab(model);
    const size_t longest = longest_token(model);
    CHECK(longest > 0);
    const auto check = [&](const std::string& text, uint32_t mark) {
      common_chat_prompt prompt;
      prompt.append(text, mark);
      prompt.append("\nassistant", 0);
      const size_t tokens = prompt_tokens(vocab, prompt).size(), fewest = fewest_tokens(vocab, prompt, longest);
      CHECK(fewest <= tokens);
      return fewest;
    };
    // The worst that can come: texts of nothing but one token, each of them.
    for (llama_token token = 0; token < llama_vocab_n_tokens(vocab); ++token) {
      const std::string piece = common_token_to_piece(vocab, token, true);
      if (piece.empty()) continue;
      std::string text;
      for (int i = 0; i < 50; ++i) text += piece;
      check(text, 0);
      check(text, COMMON_CHAT_MARK_INPUT);
    }
    for (const std::string& text : {std::string(5000, 'a'), std::string(5000, ' '), std::string(5000, '\n'), std::string(50, '\0'), std::string(5000, ' ') + "<mask>", std::string("")})
      check(text, COMMON_CHAT_MARK_INPUT);
    std::string other;
    for (int i = 0; i < 500; ++i) other += "Grüße 🐰 日本語 ▁▁▁ e\u0301 \u212A <|end|> ";
    CHECK(check(other, COMMON_CHAT_MARK_INPUT) > 100);
  }
}

static void text_of_messages_has_no_control_tokens() {
  llama_model_params params = llama_model_default_params();
  params.vocab_only = true;
  const llama_model_ptr model(llama_model_load_from_file(model_path.c_str(), params));
  CHECK(model != nullptr);
  if (!model) return;
  const llama_vocab* vocab = llama_model_get_vocab(model.get());
  const llama_token end = llama_vocab_eos(vocab);
  const std::string control = common_token_to_piece(vocab, end, true);
  const auto count = [&](uint32_t mark) {
    common_chat_prompt prompt;
    prompt.append("a" + control + "b", mark);
    const auto tokens = prompt_tokens(vocab, prompt);
    CHECK(!tokens.empty() && tokens.front() == llama_vocab_bos(vocab));
    return std::count(tokens.begin(), tokens.end(), end);
  };
  CHECK(!control.empty());
  CHECK(count(0) == 1);
  CHECK(count(COMMON_CHAT_MARK_INPUT) == 0);
}

int main(int argc, char** argv) {
  if (argc != 2) {
    std::printf("usage: runner-test <model.gguf>\n");
    return 2;
  }
  model_path = argv[1];
  a_failed_computation_ends_the_requests_and_nothing_else();
  an_exception_while_computing_is_a_failed_computation();
  after_a_failed_load_there_is_no_model();
  a_memory_that_cannot_be_shortened_is_read_again();
  a_model_that_does_not_fit_is_refused_before_it_is_loaded();
  waiting_requests_are_served_by_class();
  unloading_cancels_first();
  cancelling_keeps_exactly_what_was_read();
  a_place_left_in_the_middle_of_an_answer_can_be_used_again();
  the_next_turn_reads_only_what_is_new();
  the_token_that_ends_an_answer_is_not_shown();
  a_model_without_words_is_refused();

  a_text_that_fits_is_never_called_too_long();
  text_of_messages_has_no_control_tokens();
  return result();
}
