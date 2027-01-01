// The lines between the Host and the engine: one JSON object per line, in over stdin, out over stdout.
//
//   in                                                          out
//   {"op":"load","model","path","ctx","slots"}                  {"event":"loaded","model","slots","ctx"}
//   {"op":"generate","id","cls","kind","body"}                  {"event":"part","id","data"}, the last with data.done
//   {"op":"cancel","id"}                                        {"event":"cancelled","id"}
//   {"op":"unload"}                                             {"event":"unloaded"}
//   {"op":"status"}                                             {"event":"status","model","running","reused"}
//   anything wrong                                              {"event":"error","id"?,"code","message"}
//
// load      `slots` is the number of places, `ctx` the tokens each of them holds. Optional: `batch`, the most tokens computed
//           at once, between two looks at new lines; `cacheDir` and `digest` for saving slot state across restarts, and
//           `saveFrom` (default 2048), the minimum tokens a conversation needs to be saved. A model that is already there is
//           closed first, so after an error no model is loaded, whatever was wrong. Refused with BAD_REQUEST while requests
//           run, and then nothing changes.
// generate  `cls` is "interactive" or "background", `kind` is "chat" or "generate", `body` is the body of Ollama's /api/chat or
//           /api/generate, and `data` is one line of its answer. Without a free place the request waits, interactive ones first.
// cancel    is always answered with "cancelled", also for an id that is unknown or just finished: after it, nothing more comes
//           for that id.
// unload    cancels what runs, with "cancelled" for each request, and then closes the model.
// status    `model` is null without one. `running` counts the requests that are not finished, those that wait included.
//           `reused`: of the request that got a place last, how many tokens of its text were still in the model's memory and
//           were not read again. 0 before the first request and after a load.
// error     with an `id` ends that request. A second request with the id of a running one is therefore refused without an `id`.
//
//           BAD_REQUEST     the line or the request is wrong, or not possible now.
//           TOO_LONG        the text has more tokens than a place. The message names both numbers. For a text that is far too
//                           long the first one is a lower bound, "at least N": it is refused before it is cut into tokens.
//           LOAD_FAILED     the model file is missing, broken or of a kind that cannot answer.
//           NO_MEMORY       the model with its places does not fit, or a line is too large for the memory that is left.
//           COMPUTE_FAILED  llama.cpp failed while it computed, most likely for lack of memory. Ends every request that had a
//                           place. Those that wait go on, unless the places cannot be made again: then the model is closed.
//
// The end of the input ends the program; requests that still run get no further event.
#pragma once

#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <stdexcept>
#include <string>
#include <variant>
#include <vector>

#include <nlohmann/json.hpp>

#include "scheduler.h"

using json = nlohmann::ordered_json;

enum class ErrorCode { bad_request, too_long, load_failed, no_memory, compute_failed };
const char* error_name(ErrorCode);

// A problem that is reported to the Host as an error event.
struct EngineError : std::runtime_error {
  EngineError(ErrorCode code, const std::string& message) : std::runtime_error(message), code(code) {}
  ErrorCode code;
};

struct LoadCommand {
  std::string model, path;
  uint32_t ctx;
  int slots;
  std::optional<uint32_t> batch;
  std::optional<std::string> cache_dir;
  std::optional<std::string> digest;
  std::optional<uint32_t> save_from;
};
struct GenerateCommand { std::string id; Cls cls; bool chat; json body; };
struct CancelCommand { std::string id; };
struct UnloadCommand {};
struct StatusCommand {};
struct BadCommand {
  std::optional<std::string> id;
  std::string message;
  ErrorCode code = ErrorCode::bad_request;
  bool load = false;  // it was a load with wrong values
};
using Command = std::variant<LoadCommand, GenerateCommand, CancelCommand, UnloadCommand, StatusCommand, BadCommand>;

// Never throws for a wrong line or for lack of memory: that is a BadCommand, with the id if one could be read.
Command parse_command(const std::string& line);

json loaded_event(const std::string& model, int slots, uint32_t ctx);
json part_event(const std::string& id, json data);
json cancelled_event(const std::string& id);
json unloaded_event();
json status_event(const std::optional<std::string>& model, size_t running, size_t reused);
// Long messages are cut: those of llama.cpp can repeat a whole request.
json error_event(const std::optional<std::string>& id, ErrorCode, const std::string& message);

// One line with its line break, always valid UTF-8.
std::string to_line(const json& event);

// Cuts input into lines. A line that is longer than the limit or than the memory allows is dropped to its end: with a piece missing
// in the middle it could still be a valid request.
class LineSplitter {
 public:
  static constexpr size_t MAX_LINE = size_t{64} << 20;
  static constexpr size_t KEPT = size_t{1} << 20;  // a larger buffer is given back after its line
  explicit LineSplitter(size_t max_line = MAX_LINE) : max_line_(max_line) {}
  // For each line that ends: without its line break, or empty and why it was dropped.
  using Take = std::function<void(const std::string& line, std::optional<ErrorCode> dropped)>;
  void add(const char* data, size_t size, const Take& take);

 private:
  size_t max_line_;
  std::string line_;
  std::optional<ErrorCode> dropped_;  // the line that is being read
};
