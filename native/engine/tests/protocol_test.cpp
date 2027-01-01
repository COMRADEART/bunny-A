// Checks of the lines between the Host and the engine.
#include "../inbox.h"
#include "../protocol.h"

#include <malloc/malloc.h>

#include <cstdlib>
#include <new>

#include "check.h"

// Every request for more memory than this fails.
static size_t most_memory = SIZE_MAX;
static size_t used_memory = 0;

void* operator new(size_t size) {
  void* const memory = size > most_memory ? nullptr : std::malloc(size ? size : 1);
  if (!memory) throw std::bad_alloc();
  used_memory += malloc_size(memory);
  return memory;
}
void operator delete(void* memory) noexcept {
  used_memory -= memory ? malloc_size(memory) : 0;
  std::free(memory);
}
void operator delete(void* memory, size_t) noexcept { operator delete(memory); }

template <typename T>
static const T* as(const Command& command) { return std::get_if<T>(&command); }

static bool bad(const std::string& line, const std::optional<std::string>& id = std::nullopt) {
  const Command command = parse_command(line);
  const auto* wrong = as<BadCommand>(command);
  return wrong && !wrong->message.empty() && wrong->id == id;
}

static void reads_every_command() {
  const Command load = parse_command(R"({"op":"load","model":"m","path":"/a.gguf","ctx":4096,"slots":3,"cacheDir":"/c","digest":"d","saveFrom":64})");
  const auto* l = as<LoadCommand>(load);
  CHECK(l && l->model == "m" && l->path == "/a.gguf" && l->ctx == 4096 && l->slots == 3 && !l->batch &&
        l->cache_dir == "/c" && l->digest == "d" && l->save_from == 64u);
  const Command batch = parse_command(R"({"op":"load","model":"m","path":"/a.gguf","ctx":4096,"slots":3,"batch":8})");
  CHECK(as<LoadCommand>(batch) && as<LoadCommand>(batch)->batch == 8u && !as<LoadCommand>(batch)->cache_dir && !as<LoadCommand>(batch)->save_from);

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

using Lines = std::vector<std::optional<std::string>>;  // nullopt: dropped

static Lines add(LineSplitter& splitter, const std::string& data, ErrorCode why = ErrorCode::bad_request) {
  Lines lines;
  splitter.add(data.data(), data.size(), [&](const std::string& line, std::optional<ErrorCode> dropped) {
    CHECK(!dropped || (line.empty() && *dropped == why));
    lines.push_back(dropped ? std::nullopt : std::optional(line));
  });
  return lines;
}

static void cuts_input_into_lines() {
  LineSplitter splitter(5);
  CHECK(add(splitter, "ab") == Lines{});
  CHECK(add(splitter, "c\n\nde\nf") == (Lines{"abc", "", "de"}));
  CHECK(add(splitter, "1234\n") == Lines{"f1234"});
  // Six bytes are too many, in one piece or in several. The next line is fine again.
  CHECK(add(splitter, "123456\nok\n") == (Lines{std::nullopt, "ok"}));
  CHECK(add(splitter, "123") == Lines{});
  CHECK(add(splitter, "456") == Lines{});
  CHECK(add(splitter, "789\nok\n") == (Lines{std::nullopt, "ok"}));
}

static void a_line_never_loses_a_piece_in_the_middle() {
  const std::string begin = R"({"op":"generate","id":"a","cls":"background","kind":"generate","body":{"prompt":")" + std::string(1000, 'x');
  const std::string middle(1 << 16, 'y'), end = "zzz\"}}\n", cancel = R"({"op":"cancel","id":"b"})";
  LineSplitter splitter;
  CHECK(add(splitter, begin) == Lines{});
  most_memory = 1 << 14;
  const Lines none = add(splitter, middle, ErrorCode::no_memory);
  most_memory = SIZE_MAX;
  CHECK(none == Lines{});
  // There is memory again, and still the line must not go on as if nothing was missing.
  CHECK(add(splitter, end + cancel + "\n", ErrorCode::no_memory) == (Lines{std::nullopt, cancel}));

  // The same with the end of the line in the piece for which there is no memory.
  CHECK(add(splitter, begin) == Lines{});
  const std::string rest = middle + end + cancel + "\n";
  Lines lines;
  lines.reserve(4);
  most_memory = 1 << 14;
  splitter.add(rest.data(), rest.size(), [&](const std::string& line, std::optional<ErrorCode> dropped) {
    lines.push_back(dropped ? std::nullopt : std::optional(line));
  });
  most_memory = SIZE_MAX;
  CHECK(lines == (Lines{std::nullopt, cancel}));
}

static void a_long_line_does_not_keep_its_memory() {
  LineSplitter splitter;
  const std::string line(8 << 20, 'x');
  const size_t before = used_memory;
  const auto nothing = [](const std::string&, std::optional<ErrorCode>) {};
  splitter.add(line.data(), line.size(), nothing);
  CHECK(used_memory - before >= line.size());
  splitter.add("\n", 1, nothing);
  CHECK(used_memory - before < LineSplitter::KEPT);
}

static void without_any_memory_lines_are_counted() {
  Inbox inbox;
  const std::string cancel = R"({"op":"cancel","id":"b"})";
  most_memory = 0;
  inbox.put(cancel, std::nullopt);
  inbox.put("", ErrorCode::no_memory);
  inbox.put("", ErrorCode::bad_request);
  most_memory = SIZE_MAX;
  inbox.put(cancel, std::nullopt);
  const Inbox::Taken taken = inbox.take(/* wait */ true);
  CHECK(taken.lost == 3 && taken.commands.size() == 1 && as<CancelCommand>(taken.commands[0]) && !taken.closed);
  CHECK(inbox.take(/* wait */ false).lost == 0);
}

int main() {
  reads_every_command();
  names_what_is_wrong();
  survives_deep_nesting();
  says_which_wrong_lines_were_loads();
  a_line_too_large_for_the_memory_is_an_error();
  writes_valid_lines();
  cuts_input_into_lines();
  a_line_never_loses_a_piece_in_the_middle();
  a_long_line_does_not_keep_its_memory();
  without_any_memory_lines_are_counted();
  return result();
}
