// Checks of the scheduler. Not assert(): the engine is built in release mode, where assert does nothing.
#include "../scheduler.h"

#include <cstdio>
#include <stdexcept>

static int failures = 0;

#define CHECK(condition) \
  do { \
    if (!(condition)) { \
      std::printf("%s:%d: failed: %s\n", __FILE__, __LINE__, #condition); \
      ++failures; \
    } \
  } while (0)

template <typename Call>
static bool refused(Call call) {
  try {
    call();
  } catch (const std::invalid_argument&) {
    return true;
  }
  return false;
}

static std::optional<Placement> interactive(Scheduler& s, std::vector<int32_t> tokens) {
  return s.place({"i", Cls::interactive, std::move(tokens)});
}

static std::optional<Placement> background(Scheduler& s, std::vector<int32_t> tokens) {
  return s.place({"b", Cls::background, std::move(tokens)});
}

static bool placed(const std::optional<Placement>& p, int slot, size_t reuse) {
  return p && p->slot == slot && p->reuse == reuse;
}

static bool batch_is(const Scheduler& s, const std::vector<Work>& expected) {
  const std::vector<Work> work = s.next_batch();
  if (work.size() != expected.size()) return false;
  for (size_t i = 0; i < work.size(); ++i) {
    if (work[i].slot != expected[i].slot || work[i].count != expected[i].count) return false;
  }
  return true;
}

// Three slots, all free: slot 0 holds `first`, slot 1 holds `second`, the kept slot 2 holds `kept`.
static Scheduler holding(std::vector<int32_t> first, std::vector<int32_t> second, std::vector<int32_t> kept = {}) {
  Scheduler s(3, 8);
  background(s, {100});
  background(s, {101});
  interactive(s, {102});
  s.finished(0, std::move(first));
  s.finished(1, std::move(second));
  s.finished(2, std::move(kept));
  return s;
}

static void reuses_the_longest_common_beginning() {
  Scheduler longer = holding({1, 2, 3, 4}, {1, 2, 9});
  CHECK(placed(interactive(longer, {1, 2, 3, 4, 5}), 0, 4));

  // One token must still be read to get an answer.
  Scheduler same = holding({1, 2, 3, 4}, {1, 2, 9});
  CHECK(placed(interactive(same, {1, 2, 3, 4}), 0, 3));

  Scheduler other = holding({1, 2, 3, 4}, {1, 2, 9});
  CHECK(placed(background(other, {1, 2, 9, 7}), 1, 3));

  // The longer match wins even where both give the same reuse.
  Scheduler both = holding({1, 2, 3}, {1, 2, 3, 4});
  CHECK(placed(interactive(both, {1, 2, 3, 4}), 1, 3));
}

static void keeps_the_last_slot_for_interactive_requests() {
  Scheduler s(3, 8);
  CHECK(background(s, {1}).has_value());
  CHECK(background(s, {2}).has_value());
  CHECK(!background(s, {3}).has_value());
  CHECK(placed(interactive(s, {4}), 2, 0));
  CHECK(!interactive(s, {5}).has_value());

  // Not even for a matching conversation.
  Scheduler matching = holding({5}, {6}, {1, 2, 3});
  const auto p = background(matching, {1, 2, 3, 4});
  CHECK(p && p->slot != 2 && p->reuse == 0);
}

static void interactive_takes_the_kept_slot_on_a_tie() {
  Scheduler fresh(3, 8);
  CHECK(placed(interactive(fresh, {1}), 2, 0));
  CHECK(placed(interactive(fresh, {1}), 0, 0));

  Scheduler tied = holding({1, 2, 7}, {8}, {1, 2, 9});
  CHECK(placed(interactive(tied, {1, 2, 3}), 2, 2));

  // A longer match elsewhere beats the kept slot.
  Scheduler better = holding({1, 2, 3}, {8}, {1, 9});
  CHECK(placed(interactive(better, {1, 2, 3, 4}), 0, 3));
}

static void takes_the_slot_unused_longest_without_a_match() {
  Scheduler never_used(3, 8);
  background(never_used, {1});
  never_used.finished(0, {1});
  CHECK(placed(background(never_used, {2}), 1, 0));

  // The order of finishing counts, not the order of placing.
  Scheduler s(3, 8);
  background(s, {1});
  background(s, {2});
  s.finished(1, {2});
  s.finished(0, {1});
  CHECK(placed(background(s, {3}), 1, 0));
  s.finished(1, {3});
  CHECK(placed(background(s, {4}), 0, 0));
}

static void a_single_slot_serves_both_classes() {
  Scheduler s(1, 8);
  CHECK(placed(background(s, {1, 2}), 0, 0));
  CHECK(!interactive(s, {1, 2}).has_value());
  s.finished(0, {1, 2});
  CHECK(placed(interactive(s, {1, 2, 3}), 0, 2));
}

static void fills_a_batch_in_order_of_urgency() {
  Scheduler s(4, 8);
  background(s, {1, 2, 3, 4, 5, 6, 7, 8, 9, 10});  // slot 0, reading
  background(s, {11, 12});                         // slot 1, will answer
  interactive(s, {21, 22, 23, 24});                // slot 3, reading
  interactive(s, {31, 32});                        // slot 2, will answer
  s.advanced(1, 2);
  s.advanced(2, 2);
  CHECK(batch_is(s, {{1, 1}, {2, 1}, {3, 4}, {0, 2}}));
  // Asking does not do the work.
  CHECK(batch_is(s, {{1, 1}, {2, 1}, {3, 4}, {0, 2}}));

  s.advanced(1, 1);
  s.advanced(2, 1);
  s.advanced(3, 4);
  s.advanced(0, 2);
  CHECK(batch_is(s, {{1, 1}, {2, 1}, {3, 1}, {0, 5}}));
}

static void never_puts_more_than_the_batch_in_one_batch() {
  Scheduler s(3, 4);
  background(s, {1, 2, 3, 4, 5, 6});
  interactive(s, {1, 2, 3, 4, 5, 6});
  CHECK(batch_is(s, {{2, 4}}));
  s.advanced(2, 4);
  CHECK(batch_is(s, {{2, 2}, {0, 2}}));
  s.advanced(2, 2);
  s.advanced(0, 2);
  CHECK(batch_is(s, {{2, 1}, {0, 3}}));
}

static void reads_only_what_is_not_reused() {
  Scheduler s = holding({1, 2, 3}, {9});
  CHECK(placed(interactive(s, {1, 2, 3, 4, 5}), 0, 3));
  CHECK(batch_is(s, {{0, 2}}));
}

static void rereads_the_whole_text_when_asked() {
  Scheduler s = holding({1, 2, 3}, {9});
  CHECK(placed(interactive(s, {1, 2, 3, 4, 5}), 0, 3));
  s.reread(0);
  CHECK(batch_is(s, {{0, 5}}));
}

static void finishing_frees_the_slot_and_keeps_the_conversation() {
  Scheduler s(1, 8);
  interactive(s, {1, 2, 3, 4, 5});
  s.advanced(0, 2);
  // Cancelled after two tokens: only those can be reused.
  s.finished(0, {1, 2});
  CHECK(batch_is(s, {}));
  CHECK(placed(interactive(s, {1, 2, 3, 4, 5}), 0, 2));
  CHECK(batch_is(s, {{0, 3}}));
}

static void refuses_caller_errors() {
  CHECK(refused([] { Scheduler s(0, 8); }));
  CHECK(refused([] { Scheduler s(-1, 8); }));
  CHECK(refused([] { Scheduler s(3, 2); }));
  CHECK(!refused([] { Scheduler s(3, 3); }));
  Scheduler s(1, 8);
  CHECK(refused([&] { interactive(s, {}); }));
  // Also when there is no free slot.
  interactive(s, {1});
  CHECK(refused([&] { interactive(s, {}); }));
}

int main() {
  reuses_the_longest_common_beginning();
  keeps_the_last_slot_for_interactive_requests();
  interactive_takes_the_kept_slot_on_a_tie();
  takes_the_slot_unused_longest_without_a_match();
  a_single_slot_serves_both_classes();
  fills_a_batch_in_order_of_urgency();
  never_puts_more_than_the_batch_in_one_batch();
  reads_only_what_is_not_reused();
  rereads_the_whole_text_when_asked();
  finishing_frees_the_slot_and_keeps_the_conversation();
  refuses_caller_errors();
  if (failures) std::printf("%d checks failed\n", failures);
  return failures ? 1 : 0;
}
