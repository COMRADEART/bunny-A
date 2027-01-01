// Which place (slot) a request gets, and what is computed next. Knows nothing about llama.cpp.
#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

enum class Cls { interactive, background };
struct Request { std::string id; Cls cls; std::vector<int32_t> tokens; };
struct Placement { int slot; size_t reuse; };            // reuse = tokens already read
struct Work { int slot; size_t count; };                 // tokens of this slot in the next batch

class Scheduler {
 public:
  // The last slot is kept for interactive requests; a single slot serves both classes.
  // Throws std::invalid_argument for slots < 1 or batch < slots: every answering slot needs one token in each batch.
  Scheduler(int slots, size_t batch);

  // Occupies a free slot. nullopt: wait, and ask again later. Throws std::invalid_argument for a request without tokens.
  std::optional<Placement> place(const Request&);
  // The slot's memory cannot be shortened: the whole text of the request just placed there is read again.
  void reread(int slot);
  // The work for one batch: one token for every answering slot, then interactive reading, then background reading.
  std::vector<Work> next_batch() const;
  // This much work of a slot was done. A slot whose text is completely read is answering.
  void advanced(int slot, size_t count);
  // Frees the slot, also after a cancel. `kept` are the tokens really read; they stay there for reuse.
  void finished(int slot, std::vector<int32_t> kept);

 private:
  struct Slot {
    std::vector<int32_t> kept;   // the conversation left by the last request
    uint64_t finished_at = 0;    // order of finishing; 0: never used
    bool busy = false;
    Cls cls = Cls::interactive;  // this and the two below describe the request of a busy slot
    size_t length = 0;           // tokens of its text
    size_t read = 0;             // how many of them are read
  };

  std::vector<Slot> slots_;
  size_t batch_;
  uint64_t finishes_ = 0;
};
