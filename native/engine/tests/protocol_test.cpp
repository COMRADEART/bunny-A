// Checks of the lines between the Host and the engine.
#include "../protocol.h"

#include <cstdlib>
#include <new>

#include "check.h"

// Every request for more memory than this fails.
static size_t most_memory = SIZE_MAX;

void* operator new(size_t size) {
  void* const memory = size > most_memory ? nullptr : std::malloc(size ? size : 1);
  if (!memory) throw std::bad_alloc();
  return memory;
}
void operator delete(void* memory) noexcept { std::free(memory); }
void operator delete(void* memory, size_t) noexcept { std::free(memory); }

template <typename T>
static const T* as(const Command& command) { return std::get_if<T>(&command); }

static bool bad(const std::string& line, const std::optional<std::string>& id = std::nullopt) {
  const Command command = parse_command(line);
  const auto* wrong = as<BadCommand>(command);
  return wrong && !wrong->message.empty() && wrong->id == id;
}

static void reads_every_command() {
  const Command load = parse_command(R"({"op":"load","model":"m","path":"/a.gguf","ctx":4096,"slots":3,"cacheDir":"/c","digest":"d"})");
  const auto* l = as<LoadCommand>(load);
  CHECK(l && l->model == "m" && l->path == "/a.gguf" && l->ctx == 4096 && l->slots == 3 && !l->batch);
  const Command batch = parse_command(R"({"op":"load","model":"m","path":"/a.gguf","ctx":4096,"slots":3,"batch":8})");
  CHECK(as<LoadCommand>(batch) && as<LoadCommand>(batch)->batch == 8u);

  const Command generate = parse_command(R"({"op":"generate","id":"a","cls":"background","kind":"generate","body":{"prompt":"x"}})");
  const auto* g = as<GenerateCommand>(generate);
  CHECK(g && g->id == "a" && g->cls == Cls::background && !g->chat && g->body["prompt"] == "x");

  const Command cancel = parse_command(R"({"op":"cancel","id":"a"})");
  CHECK(as<CancelCommand>(cancel) && as<CancelCommand>(cancel)->id == "a");
  CHECK(as<UnloadCommand>(parse_command(R"({"op":"unload"})")));
  CHECK(as<StatusCommand>(parse_command(R"({"op":"status"})")));
}

static void names_what_is_wrong() {
  CHECK(bad(""));
  CHECK(bad("{\"op\":"));
  CHECK(bad("[]"));
  CHECK(bad("null"));
  CHECK(bad("{}"));
  CHECK(bad(R"({"op":5})"));
  CHECK(bad(R"({"op":"dance","id":"a"})", "a"));
  CHECK(bad(R"({"op":"cancel","id":5})"));
  CHECK(bad("{\"op\":\"cancel\",\"id\":\"\xff\"}"));
  CHECK(bad(R"({"op":"generate","id":"a","cls":"urgent","kind":"chat","body":{}})", "a"));
  CHECK(bad(R"({"op":"generate","id":"a","cls":"background","kind":"talk","body":{}})", "a"));
  CHECK(bad(R"({"op":"generate","id":"a","cls":"background","kind":"chat","body":[]})", "a"));
  CHECK(bad(R"({"op":"generate","cls":"background","kind":"chat","body":{}})"));
  for (const char* ctx : {"0", "-1", "1.5", "\"8\"", "4294967296", "null", "1e99"})
    CHECK(bad(std::string(R"({"op":"load","model":"m","path":"/a","slots":1,"ctx":)") + ctx + "}"));
}

static void survives_deep_nesting() {
  const size_t deep = 200000;
  CHECK(bad(std::string(deep, '[')));
  CHECK(bad(std::string(deep, '[') + std::string(deep, ']')));
  std::string objects;
  for (size_t i = 0; i < deep; ++i) objects += "{\"a\":";
  CHECK(bad(R"({"op":"generate","id":"a","cls":"background","kind":"chat","body":)" + objects + "1" + std::string(deep, '}') + "}"));
  // What real requests nest is let through.
  CHECK(as<GenerateCommand>(parse_command(R"({"op":"generate","id":"a","cls":"background","kind":"chat","body":{"format":)" +
                                          std::string(50, '[') + std::string(50, ']') + "}}")));
}

static void says_which_wrong_lines_were_loads() {
  const auto load = [](const std::string& line) { return std::get<BadCommand>(parse_command(line)).load; };
  CHECK(load(R"({"op":"load"})"));
  CHECK(load(R"({"op":"load","model":"m","path":"/a","slots":1,"ctx":0})"));
  CHECK(!load(R"({"op":"cancel"})") && !load(R"({"op":"dance"})") && !load("{\"op\":\"load\""));
}

static void a_line_too_large_for_the_memory_is_an_error() {
  const std::string line = R"({"op":"generate","id":"a","cls":"background","kind":"generate","body":{"prompt":")" + std::string(1 << 20, 'x') + "\"}}";
  most_memory = 1 << 16;
  const Command command = parse_command(line);
  most_memory = SIZE_MAX;
  const auto* wrong = as<BadCommand>(command);
  CHECK(wrong && !wrong->id && wrong->code == ErrorCode::no_memory && !wrong->message.empty());
  CHECK(as<GenerateCommand>(parse_command(line)));
}

static void writes_valid_lines() {
  CHECK(to_line(cancelled_event("a")) == "{\"event\":\"cancelled\",\"id\":\"a\"}\n");
  CHECK(to_line(status_event(std::nullopt, 0, 0)) == "{\"event\":\"status\",\"model\":null,\"running\":0,\"reused\":0}\n");
  CHECK(to_line(error_event(std::nullopt, ErrorCode::no_memory, "m")) == "{\"event\":\"error\",\"code\":\"NO_MEMORY\",\"message\":\"m\"}\n");
  CHECK(std::string(error_name(ErrorCode::compute_failed)) == "COMPUTE_FAILED");
  // Bytes that are no UTF-8 cannot break a line.
  CHECK(json::parse(to_line(error_event("a", ErrorCode::bad_request, "x\xff\ny"))).at("message") == "x\xEF\xBF\xBD\ny");
  // A long message is cut between two characters.
  std::string umlauts = "x";
  for (int i = 0; i < 1000; ++i) umlauts += "ä";
  const std::string cut = error_event("a", ErrorCode::bad_request, umlauts).at("message");
  CHECK(cut.size() == 499 && umlauts.compare(0, cut.size(), cut) == 0);
}

static void cuts_input_into_lines() {
  using Lines = std::vector<std::optional<std::string>>;
  LineSplitter splitter(5);
  CHECK(splitter.add("ab", 2) == Lines{});
  CHECK(splitter.add("c\n\nde\nf", 7) == (Lines{"abc", "", "de"}));
  CHECK(splitter.add("1234\n", 5) == Lines{"f1234"});
  // Six bytes are too many, in one piece or in several. The next line is fine again.
  CHECK(splitter.add("123456\nok\n", 10) == (Lines{std::nullopt, "ok"}));
  CHECK(splitter.add("123", 3) == Lines{});
  CHECK(splitter.add("456", 3) == Lines{});
  CHECK(splitter.add("789\nok\n", 7) == (Lines{std::nullopt, "ok"}));
}

int main() {
  reads_every_command();
  names_what_is_wrong();
  survives_deep_nesting();
  says_which_wrong_lines_were_loads();
  a_line_too_large_for_the_memory_is_an_error();
  writes_valid_lines();
  cuts_input_into_lines();
  return result();
}
