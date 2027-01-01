#include "scheduler.h"

#include <algorithm>
#include <stdexcept>
#include <tuple>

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
  size_t best_match = 0;  // the common beginning with the best slot
  size_t best_score = 0;  // the same, or 0 where it is too small to count
  for (int i = 0; i < open; ++i) {
    if (slots_[i].busy) continue;
    const size_t match = common_beginning(slots_[i].kept, request.tokens);
    // Every chat template starts with the same few tokens: less than a tenth of the request must not decide which
    // conversation is overwritten.
    const size_t score = match * 10 >= request.tokens.size() ? match : 0;
    bool better = best < 0 || score > best_score;
    if (!better && score == best_score) {
      const uint64_t at = slots_[i].finished_at;
      const uint64_t best_at = slots_[best].finished_at;
      // An interactive request takes the kept slot among equal matches, so that the others stay free for background
      // requests; without a match only while that slot, like the best so far, was never used.
      const bool kept_slot = interactive && i == last && (score > 0 || (at == 0 && best_at == 0));
      better = kept_slot || at < best_at;  // else the slot unused longest
    }
    if (better) {
      best = i;
      best_match = match;
      best_score = score;
    }
  }
  if (best < 0) return std::nullopt;

  Slot& slot = slots_[best];
  slot.busy = true;
  slot.cls = request.cls;
  slot.placed_at = ++placements_;
  slot.length = request.tokens.size();
  // At least one token is read, or there would be no answer.
  slot.read = std::min(best_match, slot.length - 1);
  return Placement{best, slot.read};
}

Scheduler::Slot& Scheduler::occupied(int slot) {
  Slot& s = slots_.at(slot);  // std::out_of_range is a std::logic_error too
  if (!s.busy) throw std::logic_error("the slot is not occupied");
  return s;
}

void Scheduler::reread(int slot) {
  occupied(slot).read = 0;
}

void Scheduler::restored(int slot, size_t reuse) {
  Slot& s = occupied(slot);
  if (reuse >= s.length) throw std::logic_error("at least one token must be read");
  s.read = reuse;
}

const std::vector<int32_t>& Scheduler::kept(int slot) const {
  return slots_.at(slot).kept;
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
  std::vector<size_t> reading;
  for (size_t i = 0; i < slots_.size(); ++i) {
    if (!slots_[i].busy) continue;
    if (slots_[i].read == slots_[i].length) add(i, 1);
    else reading.push_back(i);
  }
  // Interactive before background, and within a class the request placed first.
  std::sort(reading.begin(), reading.end(), [&](size_t a, size_t b) {
    return std::tie(slots_[a].cls, slots_[a].placed_at) < std::tie(slots_[b].cls, slots_[b].placed_at);
  });
  for (const size_t i : reading) add(i, slots_[i].length - slots_[i].read);
  return work;
}

void Scheduler::advanced(int slot, size_t count) {
  Slot& s = occupied(slot);
  if (s.read == s.length) return;  // an answering slot stays at the end of its text
  if (count > s.length - s.read) throw std::logic_error("more was read than the text holds");
  s.read += count;
}

void Scheduler::finished(int slot, std::vector<int32_t> kept) {
  Slot& s = occupied(slot);
  s.busy = false;
  s.kept = std::move(kept);
  s.finished_at = ++finishes_;
}
