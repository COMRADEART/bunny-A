#include "scheduler.h"

#include <algorithm>
#include <stdexcept>

static size_t common_beginning(const std::vector<int32_t>& a, const std::vector<int32_t>& b) {
  return std::mismatch(a.begin(), a.begin() + std::min(a.size(), b.size()), b.begin()).first - a.begin();
}

Scheduler::Scheduler(int slots, size_t batch) : batch_(batch) {
  if (slots < 1) throw std::invalid_argument("the scheduler needs at least one slot");
  if (batch < static_cast<size_t>(slots)) throw std::invalid_argument("a batch needs room for one token of every slot");
  slots_.resize(slots);
}

std::optional<Placement> Scheduler::place(const Request& request) {
  if (request.tokens.empty()) throw std::invalid_argument("a request needs at least one token");
  const int count = static_cast<int>(slots_.size());
  const int last = count - 1;
  const bool interactive = request.cls == Cls::interactive;
  const int open = interactive || count == 1 ? count : last;  // slots this class may use

  int best = -1;
  size_t best_match = 0;
  for (int i = 0; i < open; ++i) {
    if (slots_[i].busy) continue;
    const size_t match = common_beginning(slots_[i].kept, request.tokens);
    // On a tie an interactive request takes the kept slot, so that the others stay free for background requests.
    // Otherwise the slot unused longest is taken.
    const bool better = best < 0 || match > best_match ||
        (match == best_match && ((interactive && i == last) || slots_[i].finished_at < slots_[best].finished_at));
    if (better) {
      best = i;
      best_match = match;
    }
  }
  if (best < 0) return std::nullopt;

  Slot& slot = slots_[best];
  slot.busy = true;
  slot.cls = request.cls;
  slot.length = request.tokens.size();
  // At least one token is read, or there would be no answer.
  slot.read = std::min(best_match, slot.length - 1);
  return Placement{best, slot.read};
}

void Scheduler::reread(int slot) {
  slots_.at(slot).read = 0;
}

std::vector<Work> Scheduler::next_batch() const {
  std::vector<Work> work;
  size_t room = batch_;
  const auto add = [&](size_t slot, size_t count) {
    count = std::min(count, room);
    if (count == 0) return;
    work.push_back({static_cast<int>(slot), count});
    room -= count;
  };
  for (size_t i = 0; i < slots_.size(); ++i) {
    if (slots_[i].busy && slots_[i].read == slots_[i].length) add(i, 1);
  }
  for (const Cls cls : {Cls::interactive, Cls::background}) {
    for (size_t i = 0; i < slots_.size(); ++i) {
      if (slots_[i].busy && slots_[i].cls == cls) add(i, slots_[i].length - slots_[i].read);
    }
  }
  return work;
}

void Scheduler::advanced(int slot, size_t count) {
  Slot& s = slots_.at(slot);
  // An answering slot stays at the end of its text.
  s.read = std::min(s.read + count, s.length);
}

void Scheduler::finished(int slot, std::vector<int32_t> kept) {
  Slot& s = slots_.at(slot);
  s.busy = false;
  s.kept = std::move(kept);
  s.finished_at = ++finishes_;
}
