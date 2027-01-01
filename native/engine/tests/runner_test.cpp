// Checks of the runner with the tiny model, mostly of failures that the model itself never shows.
// Started by engine.test.mjs, which checks the model file first: runner-test <model.gguf>
#include "../runner.h"

#include <algorithm>

#include "check.h"

static std::string model_path;

// A runner whose calls into llama.cpp can be made to fail, and everything it said.
struct Bench {
  std::vector<json> events;
  int fail_at = -1;  // the number of the computation that fails, counted from 0
  int computed = 0;
  bool can_shorten = true;
  std::optional<int64_t> free_memory;  // what the graphics chip is said to have
  Runner runner;

  Bench() : runner([this](const json& event) { events.push_back(event); }, calls()) {}

  ModelCalls calls() {
    ModelCalls calls = ModelCalls::real();
    calls.compute = [this, real = calls.compute](llama_context* context, llama_batch_ext* batch) {
      return computed++ == fail_at ? -3 : real(context, batch);
    };
    calls.shorten = [this, real = calls.shorten](llama_context* context, int slot, size_t from) {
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
    CHECK(bench.end("a")["event"] == "error" && bench.end("a")["code"] == "NO_MEMORY");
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
  a_memory_that_cannot_be_shortened_is_read_again();
  a_model_that_does_not_fit_is_refused_before_it_is_loaded();
  waiting_requests_are_served_by_class();
  unloading_cancels_first();
  cancelling_keeps_exactly_what_was_read();
  text_of_messages_has_no_control_tokens();
  return result();
}
