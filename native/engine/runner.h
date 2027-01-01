// Owns the model and answers the requests. One thread only: whoever creates it, calls it.
#pragma once

#include <chrono>
#include <functional>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "answer.h"
#include "disk_cache.h"
#include "fit.h"
#include "llama-cpp.h"
#include "protocol.h"
#include "question.h"
#include "scheduler.h"

// The calls into llama.cpp that fail only in ways a small test model never shows. Tests replace them.
struct ModelCalls {
  // 0: computed.
  std::function<int(llama_context*, llama_batch_ext*)> compute;
  // Forgets what a place holds from this token on. False: this kind of memory cannot be shortened.
  std::function<bool(llama_context*, int slot, size_t from)> shorten;
  // What a model and its places need and what is free, without reserving it.
  std::function<std::vector<common_memory_breakdown_row>(const std::string& path, const llama_model_params&, const llama_context_params&)> measure;
  static ModelCalls real();
};

class Runner {
 public:
  using Emit = std::function<void(const json& event)>;
  explicit Runner(Emit emit, ModelCalls calls = ModelCalls::real());
  ~Runner();

  // Carries out one line of the Host. Reports problems as events and throws nothing for them.
  void handle(const Command& command);
  // There is work for step().
  bool busy() const;
  // Gives free places to waiting requests and computes one batch. A failure ends the requests that had a place.
  void step();

 private:
  using Clock = std::chrono::steady_clock;
  struct Job;
  struct Loaded;

  void load(const LoadCommand&);
  void check_memory(const std::string& path, const llama_model_params&, const llama_context_params&) const;
  void save_places();
  void unload();
  void generate(const GenerateCommand&);
  void cancel(const std::string& id);

  std::unique_ptr<Job> prepare(const GenerateCommand&) const;
  void place_waiting();
  void choose_token(int slot);
  void send_part(const Job&, const Answer::Part&) const;
  void send_last(const Job&, const Answer::Part&, const char* done_reason) const;
  // The place keeps what the model has read for the next request.
  void free_place(int slot);
  void compute();
  // `why` is for the Host, and is not written to the log.
  void computing_failed(const std::string& why);

  Emit emit_;
  ModelCalls calls_;
  std::unique_ptr<Loaded> loaded_;
  std::vector<std::unique_ptr<Job>> waiting_;  // in the order of arrival
  size_t reused_ = 0;
};
