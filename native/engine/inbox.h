// The commands that were read and not carried out yet, between the thread that reads and the one that owns the model.
#pragma once

#include <condition_variable>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "protocol.h"

class Inbox {
 public:
  // One line as LineSplitter hands it over. A line for which there is no memory is counted instead. Not for every
  // case: the JSON library needs memory in its destructors too, and without it the program ends.
  void put(const std::string& line, std::optional<ErrorCode> dropped) noexcept {
    try {
      if (!dropped) put(parse_command(line));
      else if (*dropped == ErrorCode::no_memory) put(BadCommand{std::nullopt, "There is not enough memory for this line.", *dropped});
      else put(BadCommand{std::nullopt, "A line may have at most 64 MiB."});
    } catch (const std::bad_alloc&) {
      {
        const std::lock_guard<std::mutex> lock(mutex_);
        ++lost_;
      }
      changed_.notify_one();
    }
  }

  void close() {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      closed_ = true;
    }
    changed_.notify_one();
  }

  // lost: so many lines were not understood for lack of memory. closed: nothing more will come.
  struct Taken { std::vector<Command> commands; size_t lost; bool closed; };
  Taken take(bool wait) {
    std::unique_lock<std::mutex> lock(mutex_);
    if (wait) changed_.wait(lock, [&] { return closed_ || lost_ > 0 || !commands_.empty(); });
    Taken taken{std::move(commands_), lost_, closed_};
    commands_.clear();
    lost_ = 0;
    return taken;
  }

 private:
  void put(Command command) {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      commands_.push_back(std::move(command));
    }
    changed_.notify_one();
  }

  std::mutex mutex_;
  std::condition_variable changed_;
  std::vector<Command> commands_;
  size_t lost_ = 0;
  bool closed_ = false;
};
