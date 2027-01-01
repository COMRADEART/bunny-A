#include "protocol.h"

#include <cstring>
#include <limits>

// Values nested deeper are refused: llama.cpp walks schemas and messages with recursion.
static constexpr int MAX_DEPTH = 100;
static constexpr size_t MAX_MESSAGE = 500;

const char* error_name(ErrorCode code) {
  switch (code) {
    case ErrorCode::bad_request: return "BAD_REQUEST";
    case ErrorCode::too_long: return "TOO_LONG";
    case ErrorCode::load_failed: return "LOAD_FAILED";
    case ErrorCode::no_memory: return "NO_MEMORY";
    case ErrorCode::compute_failed: return "COMPUTE_FAILED";
  }
  return "BAD_REQUEST";
}

static std::string text(const json& line, const char* name) {
  const auto found = line.find(name);
  if (found == line.end() || !found->is_string() || found->get_ref<const std::string&>().empty())
    throw EngineError(ErrorCode::bad_request, std::string("\"") + name + "\" must be a text that is not empty.");
  return found->get<std::string>();
}

static uint32_t count(const json& line, const char* name) {
  const auto found = line.find(name);
  const auto most = std::numeric_limits<int32_t>::max();
  if (found == line.end() || !found->is_number_integer() || *found < 1 || *found > most)
    throw EngineError(ErrorCode::bad_request, std::string("\"") + name + "\" must be a whole number from 1 to " + std::to_string(most) + ".");
  return found->get<uint32_t>();
}

static LoadCommand load_command(const json& line) {
  LoadCommand load{text(line, "model"), text(line, "path"), count(line, "ctx"), static_cast<int>(count(line, "slots")),
                   std::nullopt, std::nullopt, std::nullopt, std::nullopt};
  if (line.contains("batch")) load.batch = count(line, "batch");
  if (line.contains("cacheDir")) load.cache_dir = text(line, "cacheDir");
  if (line.contains("digest")) load.digest = text(line, "digest");
  if (line.contains("saveFrom")) load.save_from = count(line, "saveFrom");
  return load;
}

static GenerateCommand generate_command(json& line) {
  const std::string cls = text(line, "cls");
  if (cls != "interactive" && cls != "background")
    throw EngineError(ErrorCode::bad_request, "\"cls\" must be \"interactive\" or \"background\".");
  const std::string kind = text(line, "kind");
  if (kind != "chat" && kind != "generate") throw EngineError(ErrorCode::bad_request, "\"kind\" must be \"chat\" or \"generate\".");
  const auto body = line.find("body");
  if (body == line.end() || !body->is_object()) throw EngineError(ErrorCode::bad_request, "\"body\" must be an object.");
  return {text(line, "id"), cls == "interactive" ? Cls::interactive : Cls::background, kind == "chat", std::move(*body)};
}

static Command parse(const std::string& line) {
  bool too_deep = false;
  const auto watch_depth = [&](int depth, json::parse_event_t, json&) {
    too_deep = too_deep || depth > MAX_DEPTH;
    return !too_deep;  // false drops the value, so nothing deep is ever built
  };
  json value = json::parse(line, watch_depth, /* allow_exceptions */ false);
  if (too_deep) return BadCommand{std::nullopt, "The line is nested too deeply."};
  if (value.is_discarded()) return BadCommand{std::nullopt, "The line is not valid JSON in UTF-8."};
  if (!value.is_object()) return BadCommand{std::nullopt, "The line is not a JSON object."};

  try {
    const std::string op = text(value, "op");
    if (op == "load") return load_command(value);
    if (op == "generate") return generate_command(value);
    if (op == "cancel") return CancelCommand{text(value, "id")};
    if (op == "unload") return UnloadCommand{};
    if (op == "status") return StatusCommand{};
    throw EngineError(ErrorCode::bad_request, "\"op\" must be load, generate, cancel, unload or status.");
  } catch (const EngineError& error) {
    const auto id = value.find("id");
    const auto op = value.find("op");
    return BadCommand{id != value.end() && id->is_string() ? std::optional(id->get<std::string>()) : std::nullopt, error.what(), error.code,
                      op != value.end() && *op == "load"};
  }
}

Command parse_command(const std::string& line) {
  try {
    return parse(line);
  } catch (const std::bad_alloc&) {
    return BadCommand{std::nullopt, "There is not enough memory for this line.", ErrorCode::no_memory};
  }
}

json loaded_event(const std::string& model, int slots, uint32_t ctx) {
  return {{"event", "loaded"}, {"model", model}, {"slots", slots}, {"ctx", ctx}};
}

json part_event(const std::string& id, json data) {
  return {{"event", "part"}, {"id", id}, {"data", std::move(data)}};
}

json cancelled_event(const std::string& id) {
  return {{"event", "cancelled"}, {"id", id}};
}

json unloaded_event() {
  return {{"event", "unloaded"}};
}

json status_event(const std::optional<std::string>& model, size_t running, size_t reused) {
  return {{"event", "status"}, {"model", model ? json(*model) : json(nullptr)}, {"running", running}, {"reused", reused}};
}

json error_event(const std::optional<std::string>& id, ErrorCode code, const std::string& message) {
  json event = {{"event", "error"}};
  if (id) event["id"] = *id;
  event["code"] = error_name(code);
  size_t size = message.size();
  if (size > MAX_MESSAGE) {
    size = MAX_MESSAGE;
    while (size > 0 && (message[size] & 0xC0) == 0x80) --size;  // not in the middle of a character
  }
  event["message"] = message.substr(0, size);
  return event;
}

std::string to_line(const json& event) {
  return event.dump(-1, ' ', false, json::error_handler_t::replace) + "\n";
}

void LineSplitter::add(const char* data, size_t size, const Take& take) {
  const char* const end = data + size;
  while (data < end) {
    const auto* const found = static_cast<const char*>(std::memchr(data, '\n', end - data));
    const char* const stop = found ? found : end;
    if (!dropped_ && line_.size() + (stop - data) > max_line_) dropped_ = ErrorCode::bad_request;
    try {
      if (!dropped_) line_.append(data, stop);
    } catch (const std::bad_alloc&) {
      dropped_ = ErrorCode::no_memory;
    }
    if (dropped_) std::string().swap(line_);
    if (!found) break;
    take(line_, dropped_);
    if (line_.capacity() > KEPT) std::string().swap(line_);
    else line_.clear();
    dropped_.reset();
    data = found + 1;
  }
}
