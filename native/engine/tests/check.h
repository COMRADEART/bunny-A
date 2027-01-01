// Checks for the C++ tests. Not assert(): the engine is built in release mode, where assert does nothing.
#pragma once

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

template <typename Error = std::invalid_argument, typename Call>
static bool refused(Call call) {
  try {
    call();
  } catch (const Error&) {
    return true;
  }
  return false;
}

static int result() {
  if (failures) std::printf("%d checks failed\n", failures);
  return failures ? 1 : 0;
}
