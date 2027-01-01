#include "runner.h"

#include <algorithm>
#include <atomic>
#include <ctime>

#include "build-info.h"
#include "journal.h"
#include "log.h"

// The most tokens computed at once if the Host does not say: after a cancel at most this many are still read.
static constexpr uint32_t BATCH = 512;
static constexpr int MAX_SLOTS = 64;
// In all places together. llama.cpp keeps a list entry for every token even while it only measures, so an absurd number
// would fill the memory before the measurement could say no. Three places of a million tokens still pass.
static constexpr uint64_t MAX_TOKENS = uint64_t{1} << 22;
static constexpr uint64_t DISK_CACHE_MAX_BYTES = uint64_t{8} << 30;
static constexpr auto DISK_CACHE_MAX_AGE = std::chrono::hours(24);
static constexpr uint32_t DEFAULT_SAVE_FROM = 2048;

// llama.cpp writes to the log only while it loads or computes. What it says about templates, grammars and answers can
// repeat the text of a request, so at any other time it is dropped.
static std::atomic<bool> library_may_log{false};

namespace {
struct LibraryLog {
  LibraryLog() { library_may_log = true; }
  ~LibraryLog() { library_may_log = false; }
};
}  // namespace

static void write_log(ggml_log_level level, const char* text, void*) {
  if (library_may_log && level != GGML_LOG_LEVEL_DEBUG) write_journal(text);
}

static void prepare_library() {
  common_log_set_verbosity_thold(-1);  // the common library only logs about templates and answers
  llama_log_set(write_log, nullptr);
  llama_backend_init();
}

ModelCalls ModelCalls::real() {
  return {
      [](llama_context* context, llama_batch_ext* batch) { return llama_process(context, LLAMA_PROCESS_TYPE_DECODE, batch); },
      [](llama_context* context, int slot, size_t from) {
        return llama_memory_seq_rm(llama_get_memory(context), slot, static_cast<llama_pos>(from), -1);
      },
      [](const std::string& path, const llama_model_params& model, const llama_context_params& context) {
        return common_fit_measure({path}, &model, &context, nullptr, nullptr, GGML_LOG_LEVEL_ERROR);
      },
  };
}

struct Runner::Job {
  Request request;  // with the tokens of the text to read
  bool chat;
  bool stream;
  int num_predict;
  std::string model;
  std::unique_ptr<Answer> answer;
  common_sampler_ptr sampler;
  std::set<llama_token> preserved;  // control tokens that the parser of the answer needs to see
  Clock::time_point arrived = Clock::now();

  // Since it has a place:
  Clock::time_point placed, first_token;
  std::vector<llama_token> memory;  // exactly the tokens the model holds in this place
  llama_token next = LLAMA_TOKEN_NULL;  // chosen, but not read by the model yet
  int32_t output = -1;              // where the batch holds the values for the next token
  int chosen = 0;                   // tokens of the answer

  bool reading() const { return memory.size() < request.tokens.size(); }
};

struct Runner::Loaded {
  std::string name;
  int slots;
  uint32_t ctx;  // tokens in one place
  llama_context_params params;
  llama_model_ptr model;
  size_t longest;  // from longest_token
  common_chat_templates_ptr templates;
  std::set<std::string> ids;
  std::optional<DiskCache> disk_cache;
  uint32_t save_from = DEFAULT_SAVE_FROM;
  // Replaced together after a failure.
  llama_context_ptr context;
  llama_batch_ext_ptr batch;
  std::optional<Scheduler> scheduler;
  std::vector<std::unique_ptr<Job>> places;
  std::vector<bool> dirty;

  // False: llama.cpp could not do it.
  bool open_context() {
    places.clear();
    dirty.clear();
    scheduler.reset();
    batch.reset();
    context.reset();  // first: two contexts at once may not fit
    context.reset(llama_init_from_model(model.get(), params));
    if (!context) return false;
    batch.reset(llama_batch_ext_init(context.get()));
    scheduler.emplace(slots, llama_n_batch(context.get()));
    places.resize(slots);
    dirty.assign(slots, false);
    return true;
  }
};

Runner::Runner(Emit emit, ModelCalls calls) : emit_(std::move(emit)), calls_(std::move(calls)) {
  static const bool prepared = (prepare_library(), true);
  (void)prepared;
}

Runner::~Runner() {
  if (!loaded_) return;
  for (int slot = 0; slot < loaded_->slots; ++slot) {
    if (loaded_->places[slot]) free_place(slot);
  }
  save_places();
  const LibraryLog log;
  loaded_.reset();
}

void Runner::handle(const Command& command) {
  std::optional<std::string> id;
  try {
    if (const auto* c = std::get_if<LoadCommand>(&command)) {
      load(*c);
    } else if (const auto* c = std::get_if<GenerateCommand>(&command)) {
      if (loaded_ && loaded_->ids.count(c->id)) throw EngineError(ErrorCode::bad_request, "A request with the id \"" + c->id + "\" is still running.");
      id = c->id;
      generate(*c);
    } else if (const auto* c = std::get_if<CancelCommand>(&command)) {
      cancel(c->id);
    } else if (std::get_if<UnloadCommand>(&command)) {
      unload();
      emit_(unloaded_event());
    } else if (std::get_if<StatusCommand>(&command)) {
      emit_(status_event(loaded_ ? std::optional(loaded_->name) : std::nullopt, loaded_ ? loaded_->ids.size() : 0, reused_));
    } else {
      const auto& bad = std::get<BadCommand>(command);
      // An error with the id of a running request would end that one.
      const bool taken = bad.id && loaded_ && loaded_->ids.count(*bad.id);
      emit_(error_event(taken ? std::nullopt : bad.id, bad.code, bad.message));
      if (bad.load && !busy()) unload();
    }
  } catch (const EngineError& error) {
    emit_(error_event(id, error.code, error.what()));
  } catch (const std::bad_alloc&) {
    emit_(error_event(id, ErrorCode::no_memory, "There is not enough memory for this."));
  } catch (const std::exception& error) {
    emit_(error_event(id, ErrorCode::bad_request, error.what()));
  }
}

bool Runner::busy() const {
  return loaded_ && !loaded_->ids.empty();
}

static std::string mebibytes(int64_t bytes) {
  return std::to_string(bytes >> 20) + " MiB";
}

// Asked before anything is reserved: a try that fails could first push everything else out of the memory.
void Runner::check_memory(const std::string& path, const llama_model_params& model, const llama_context_params& context) const {
  std::vector<common_memory_breakdown_row> rows;
  try {
    rows = calls_.measure(path, model, context);
  } catch (const std::bad_alloc&) {
    throw;
  } catch (const std::exception& error) {
    throw EngineError(ErrorCode::load_failed, std::string("llama.cpp cannot open the model file: ") + error.what());
  }
  for (const auto& row : rows) {
    const auto needed = static_cast<int64_t>(row.model + row.context + row.compute);
    if (row.kind == common_memory_breakdown_row::DEVICE && row.total > 0 && needed > row.free)
      throw EngineError(ErrorCode::no_memory, "The model with its places needs " + mebibytes(needed) + ", and the graphics chip can use " +
                                                  mebibytes(row.free) + ".");
  }
}

void Runner::load(const LoadCommand& command) {
  if (busy()) throw EngineError(ErrorCode::bad_request, "A model cannot be loaded while requests run.");
  unload();
  const uint32_t batch = command.batch.value_or(BATCH);
  if (command.slots > MAX_SLOTS) throw EngineError(ErrorCode::bad_request, "There can be at most " + std::to_string(MAX_SLOTS) + " slots.");
  if (batch < static_cast<uint32_t>(command.slots)) throw EngineError(ErrorCode::bad_request, "\"batch\" must not be smaller than \"slots\".");
  if (uint64_t{command.ctx} * command.slots > MAX_TOKENS)
    throw EngineError(ErrorCode::no_memory, "The places may hold at most " + std::to_string(MAX_TOKENS) + " tokens together.");

  const LibraryLog log;
  auto loaded = std::make_unique<Loaded>();
  loaded->name = command.model;
  loaded->slots = command.slots;
  loaded->ctx = command.ctx;
  // Every place has its own memory (kv_unified stays off). swa_full stays on: with a sliding window only, no place could
  // go back to an earlier point of its text, and nothing would be reused.
  loaded->params = llama_context_default_params();
  loaded->params.n_ctx = command.ctx * command.slots;
  loaded->params.n_seq_max = command.slots;
  loaded->params.n_batch = batch;
  loaded->params.n_ubatch = std::min(batch, BATCH);
  loaded->params.n_outputs_max = command.slots;
  const llama_model_params params = llama_model_default_params();

  check_memory(command.path, params, loaded->params);
  loaded->model.reset(llama_model_load_from_file(command.path.c_str(), params));
  if (!loaded->model) throw EngineError(ErrorCode::load_failed, "llama.cpp cannot load the model file.");
  if (!llama_model_has_decoder(loaded->model.get()) || llama_model_has_encoder(loaded->model.get()) || llama_model_is_diffusion(loaded->model.get()))
    throw EngineError(ErrorCode::load_failed, "This kind of model cannot answer.");
  // llama.cpp ends the program when it is asked about the tokens of such a model.
  if (llama_vocab_type(llama_model_get_vocab(loaded->model.get())) == LLAMA_VOCAB_TYPE_NONE)
    throw EngineError(ErrorCode::load_failed, "The model file has no vocabulary.");
  try {
    loaded->templates = common_chat_templates_init(loaded->model.get(), "");
  } catch (const std::exception& error) {
    throw EngineError(ErrorCode::load_failed, std::string("The chat template of the model cannot be used: ") + error.what());
  }
  loaded->longest = longest_token(loaded->model.get());
  // The file was fine until here, so what is missing is memory.
  if (!loaded->open_context()) throw EngineError(ErrorCode::no_memory, "The places of the model do not fit in the memory.");

  loaded->save_from = command.save_from.value_or(DEFAULT_SAVE_FROM);
  if (command.cache_dir && command.digest) {
    const std::string key = *command.digest + "\n" + llama_commit() + "\n" + std::to_string(command.ctx);
    loaded->disk_cache.emplace(*command.cache_dir, key, DISK_CACHE_MAX_BYTES, DISK_CACHE_MAX_AGE);
    loaded->disk_cache->sweep();
  }

  loaded_ = std::move(loaded);
  reused_ = 0;
  emit_(loaded_event(loaded_->name, loaded_->slots, loaded_->ctx));
}

void Runner::save_places() {
  if (!loaded_ || !loaded_->disk_cache || !loaded_->context || !loaded_->scheduler) return;
  for (int slot = 0; slot < loaded_->slots; ++slot) {
    if (!loaded_->dirty[slot]) continue;
    const std::vector<int32_t>& tokens = loaded_->scheduler->kept(slot);
    if (tokens.size() < loaded_->save_from) continue;
    try {
      const std::filesystem::path tmp = loaded_->disk_cache->begin(tokens);
      if (tmp.empty()) continue;
      const size_t written = llama_state_seq_save_file(loaded_->context.get(), tmp.c_str(), slot, tokens.data(), tokens.size());
      if (written > 0) {
        loaded_->disk_cache->commit(tmp);
        loaded_->dirty[slot] = false;
      } else {
        std::error_code ec;
        std::filesystem::remove(tmp, ec);
      }
    } catch (const std::exception&) {
      write_journal("bunny-engine: could not save a place to disk\n");
    }
  }
}

void Runner::unload() {
  if (!loaded_) return;
  const std::set<std::string> ids = loaded_->ids;
  for (const std::string& id : ids) cancel(id);
  save_places();
  const LibraryLog log;
  loaded_.reset();
}

std::unique_ptr<Runner::Job> Runner::prepare(const GenerateCommand& command) const {
  Question question = read_question(command.chat, command.body);
  if (!question.model.empty() && question.model != loaded_->name)
    throw EngineError(ErrorCode::bad_request, "The loaded model is \"" + loaded_->name + "\", not \"" + question.model + "\".");
  const llama_vocab* vocab = llama_model_get_vocab(loaded_->model.get());
  common_chat_session session = open_session(loaded_->templates.get(), vocab, question);

  const auto too_long = [&](const std::string& length) {
    return EngineError(ErrorCode::too_long, "The text has " + length + " tokens, and there is room for " + std::to_string(loaded_->ctx) + ".");
  };
  // Cutting 30 MB into tokens takes seconds, in which no cancel is heard.
  const size_t fewest = fewest_tokens(vocab, session.prompt(), loaded_->longest);
  if (fewest > loaded_->ctx) throw too_long("at least " + std::to_string(fewest));

  auto job = std::make_unique<Job>();
  job->request = {command.id, command.cls, prompt_tokens(vocab, session.prompt())};
  job->chat = command.chat;
  job->stream = question.stream;
  job->num_predict = question.num_predict;
  job->model = loaded_->name;
  job->preserved = question.sampling.preserved_tokens;
  const std::vector<llama_token>& tokens = job->request.tokens;
  if (tokens.empty()) throw EngineError(ErrorCode::bad_request, "The model's chat template makes an empty text of this request.");
  if (tokens.size() > loaded_->ctx) throw too_long(std::to_string(tokens.size()));

  job->sampler.reset(common_sampler_init(loaded_->model.get(), question.sampling));
  if (!job->sampler) throw EngineError(ErrorCode::bad_request, "The options or the format cannot be used.");
  // The penalty for repeating looks back this far, also into the text that was read.
  const size_t last = std::min<size_t>(tokens.size(), question.sampling.penalty_last_n);
  for (size_t i = tokens.size() - last; i < tokens.size(); ++i) common_sampler_accept(job->sampler.get(), tokens[i], /* is_generated */ false);
  job->answer = std::make_unique<Answer>(std::move(session), std::move(question.stops), question.stream, vocab);
  return job;
}

void Runner::generate(const GenerateCommand& command) {
  if (!loaded_) throw EngineError(ErrorCode::bad_request, "No model is loaded.");
  waiting_.push_back(prepare(command));
  loaded_->ids.insert(command.id);
}

void Runner::cancel(const std::string& id) {
  if (loaded_ && loaded_->ids.erase(id)) {
    const auto is_it = [&](const std::unique_ptr<Job>& job) { return job && job->request.id == id; };
    waiting_.erase(std::remove_if(waiting_.begin(), waiting_.end(), is_it), waiting_.end());
    const auto placed = std::find_if(loaded_->places.begin(), loaded_->places.end(), is_it);
    if (placed != loaded_->places.end()) free_place(static_cast<int>(placed - loaded_->places.begin()));
  }
  emit_(cancelled_event(id));
}

void Runner::place_waiting() {
  for (const Cls cls : {Cls::interactive, Cls::background}) {
    for (auto it = waiting_.begin(); it != waiting_.end();) {
      if ((*it)->request.cls != cls) {
        ++it;
        continue;
      }
      const std::optional<Placement> placement = loaded_->scheduler->place((*it)->request);
      if (!placement) break;  // and so for every other one of this class
      std::unique_ptr<Job> job = std::move(*it);
      it = waiting_.erase(it);

      size_t reuse = placement->reuse;
      bool prepared = false;
      const std::vector<llama_token>& tokens = job->request.tokens;
      if (loaded_->disk_cache && tokens.size() > 1 && reuse + 1 < tokens.size()) {
        const size_t at_least = std::max<size_t>(reuse + 1, std::max<size_t>(1, tokens.size() / 10));
        if (const std::optional<Saved> saved = loaded_->disk_cache->best(tokens, at_least)) {
          const size_t match = static_cast<size_t>(
              std::mismatch(saved->tokens.begin(), saved->tokens.begin() + std::min(saved->tokens.size(), tokens.size()), tokens.begin()).first -
              saved->tokens.begin());
          const size_t disk_reuse = std::min(match, tokens.size() - 1);
          if (disk_reuse > reuse) {
            llama_memory_seq_rm(llama_get_memory(loaded_->context.get()), placement->slot, -1, -1);
            std::vector<llama_token> file_tokens(saved->tokens.size());
            size_t loaded_count = 0;
            const size_t read_bytes = llama_state_seq_load_file(
                loaded_->context.get(), saved->file.c_str(), placement->slot, file_tokens.data(), file_tokens.size(), &loaded_count);
            bool ok = read_bytes > 0 && loaded_count == saved->tokens.size() && file_tokens == saved->tokens;
            if (ok && disk_reuse < loaded_count) ok = calls_.shorten(loaded_->context.get(), placement->slot, disk_reuse);
            if (ok) {
              loaded_->scheduler->restored(placement->slot, disk_reuse);
              reuse = disk_reuse;
            } else {
              llama_memory_seq_rm(llama_get_memory(loaded_->context.get()), placement->slot, -1, -1);
              if (read_bytes == 0 || loaded_count != saved->tokens.size() || file_tokens != saved->tokens) {
                loaded_->disk_cache->remove(saved->file);
              }
              loaded_->scheduler->reread(placement->slot);
              reuse = 0;
            }
            prepared = true;
          }
        }
      }
      if (!prepared && !calls_.shorten(loaded_->context.get(), placement->slot, reuse)) {
        // Removing a whole conversation always works.
        llama_memory_seq_rm(llama_get_memory(loaded_->context.get()), placement->slot, -1, -1);
        loaded_->scheduler->reread(placement->slot);
        reuse = 0;
      }
      job->memory.assign(tokens.begin(), tokens.begin() + static_cast<std::ptrdiff_t>(reuse));
      job->placed = Clock::now();
      reused_ = reuse;
      loaded_->places[placement->slot] = std::move(job);
    }
  }
}

void Runner::step() {
  if (!busy()) return;
  try {
    compute();
  } catch (const std::exception& error) {
    write_journal("bunny-engine: computing failed with an exception\n");
    computing_failed(error.what());
  }
}

static std::string llama_says(int code) {
  const std::string why = "llama.cpp says " + std::to_string(code);
  write_journal("bunny-engine: computing failed, " + why + "\n");
  return why;
}

void Runner::compute() {
  place_waiting();
  const std::vector<Work> work = loaded_->scheduler->next_batch();

  llama_batch_ext* batch = loaded_->batch.get();
  llama_batch_ext_clear(batch);
  for (const Work& w : work) {
    Job& job = *loaded_->places[w.slot];
    const bool reading = job.reading();
    job.output = -1;
    for (size_t i = 0; i < w.count; ++i) {
      const size_t at = job.memory.size() + i;
      const auto position = static_cast<llama_pos>(at);
      const int32_t index = llama_batch_ext_add_token(batch, w.slot, reading ? job.request.tokens[at] : job.next);
      if (index < 0 || !llama_batch_ext_set_pos(batch, index, &position)) return computing_failed(llama_says(index));
      if (at + 1 < job.request.tokens.size()) continue;
      llama_batch_ext_set_output_logits(batch, index, true);
      job.output = index;
    }
  }

  int code;
  {
    const LibraryLog log;
    code = calls_.compute(loaded_->context.get(), batch);
  }
  if (code != 0) return computing_failed(llama_says(code));

  for (const Work& w : work) {
    Job& job = *loaded_->places[w.slot];
    if (job.reading()) {
      const auto from = job.request.tokens.begin() + static_cast<std::ptrdiff_t>(job.memory.size());
      job.memory.insert(job.memory.end(), from, from + static_cast<std::ptrdiff_t>(w.count));
    } else {
      job.memory.push_back(job.next);
    }
    loaded_->dirty[w.slot] = true;
    loaded_->scheduler->advanced(w.slot, w.count);
  }
  for (const Work& w : work) {
    if (loaded_->places[w.slot]->output < 0) continue;
    try {
      choose_token(w.slot);
    } catch (const std::exception& error) {
      const std::string id = loaded_->places[w.slot]->request.id;
      free_place(w.slot);
      loaded_->ids.erase(id);
      emit_(error_event(id, ErrorCode::bad_request, std::string("The answer could not be continued: ") + error.what()));
    }
  }
}

void Runner::choose_token(int slot) {
  Job& job = *loaded_->places[slot];
  const llama_vocab* vocab = llama_model_get_vocab(loaded_->model.get());
  job.next = common_sampler_sample(job.sampler.get(), loaded_->context.get(), job.output);
  common_sampler_accept(job.sampler.get(), job.next, /* is_generated */ true);
  if (++job.chosen == 1) job.first_token = Clock::now();

  const std::string piece = common_token_to_piece(vocab, job.next, job.preserved.count(job.next) > 0);
  const bool ended = llama_vocab_is_eog(vocab, job.next);
  Answer::Part part;
  if (!ended) part = job.answer->add(piece, job.next);
  const char* reason = nullptr;
  if (ended || job.answer->stopped()) reason = "stop";
  else if (job.num_predict > 0 && job.chosen >= job.num_predict) reason = "length";
  else if (job.memory.size() >= loaded_->ctx) reason = "length";  // no room to read this token

  if (!part.empty()) send_part(job, part);
  if (!reason) return;
  part = ended ? job.answer->finish(piece, job.next) : job.answer->finish();
  if (job.stream && !part.empty()) {
    send_part(job, part);
    part = {};
  }
  send_last(job, part, reason);
  loaded_->ids.erase(job.request.id);
  free_place(slot);
}

// The time as Ollama writes it, in UTC.
static std::string timestamp() {
  const auto now = std::chrono::system_clock::now();
  const std::time_t seconds = std::chrono::system_clock::to_time_t(now);
  const auto micros = std::chrono::duration_cast<std::chrono::microseconds>(now.time_since_epoch()).count() % 1000000;
  std::tm utc{};
  gmtime_r(&seconds, &utc);
  char date[32], text[48];
  std::strftime(date, sizeof date, "%Y-%m-%dT%H:%M:%S", &utc);
  std::snprintf(text, sizeof text, "%s.%06dZ", date, static_cast<int>(micros));
  return text;
}

// One line of an answer, without what comes after "done".
static json line_of_answer(const std::string& model, bool chat, const Answer::Part& part, bool done) {
  json data = {{"model", model}, {"created_at", timestamp()}};
  json message = json::object();
  json& into = chat ? message : data;
  if (chat) message["role"] = "assistant";
  into[chat ? "content" : "response"] = part.content;
  if (!part.thinking.empty()) into["thinking"] = part.thinking;
  if (!part.tool_calls.empty()) into["tool_calls"] = part.tool_calls;
  if (chat) data["message"] = std::move(message);
  data["done"] = done;
  return data;
}

void Runner::send_part(const Job& job, const Answer::Part& part) const {
  emit_(part_event(job.request.id, line_of_answer(job.model, job.chat, part, false)));
}

void Runner::send_last(const Job& job, const Answer::Part& part, const char* done_reason) const {
  const auto now = Clock::now();
  const auto nanoseconds = [](Clock::duration duration) { return std::chrono::duration_cast<std::chrono::nanoseconds>(duration).count(); };
  json data = line_of_answer(job.model, job.chat, part, true);
  data["done_reason"] = done_reason;
  data["total_duration"] = nanoseconds(now - job.arrived);
  data["load_duration"] = 0;  // the model was there already
  data["prompt_eval_count"] = job.request.tokens.size();
  data["prompt_eval_duration"] = nanoseconds(job.first_token - job.placed);
  data["eval_count"] = job.chosen;
  data["eval_duration"] = nanoseconds(now - job.first_token);
  emit_(part_event(job.request.id, std::move(data)));
}

void Runner::free_place(int slot) {
  const std::unique_ptr<Job> job = std::move(loaded_->places[slot]);
  loaded_->scheduler->finished(slot, job->memory);
}

void Runner::computing_failed(const std::string& why) {
  // All but those that wait. One may have left the queue without reaching its place.
  std::set<std::string> ended = loaded_->ids;
  for (const std::unique_ptr<Job>& job : waiting_) ended.erase(job->request.id);
  // After a failure the Metal part of llama.cpp refuses all further work of this context, so everybody gets a new one.
  bool open = false;
  try {
    const LibraryLog log;
    open = loaded_->open_context();
  } catch (const std::exception&) {
  }
  // If nobody had a place, the next try would fail in the same way, and so on for ever.
  if (!open || ended.empty()) {
    write_journal("bunny-engine: the model is closed, it cannot go on\n");
    ended = loaded_->ids;
    waiting_.clear();
    loaded_.reset();
  }
  for (const std::string& id : ended) {
    if (loaded_) loaded_->ids.erase(id);
    emit_(error_event(id, ErrorCode::compute_failed, "The model could not go on computing, most likely for lack of memory (" + why + ")."));
  }
}
