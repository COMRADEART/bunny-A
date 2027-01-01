#include "journal.h"

#include <fcntl.h>
#include <unistd.h>

#include <cerrno>
#include <cstdlib>
#include <exception>

#include "ggml.h"

static int journal = STDERR_FILENO;  // -1: there was no stderr

bool open_journal() {
  const int null = open("/dev/null", O_RDWR);
  if (null < 0) return false;
  journal = fcntl(STDERR_FILENO, F_DUPFD_CLOEXEC, STDERR_FILENO + 1);
  if (dup2(null, STDOUT_FILENO) < 0 || dup2(null, STDERR_FILENO) < 0) return false;
  if (null > STDERR_FILENO) close(null);

  // These messages name places in the source, tensors and numbers, and never what a request says.
  ggml_set_abort_callback([](const char* message) { write_journal(std::string(message) + "\n"); });
  // The message of the exception could repeat a request.
  std::set_terminate([] {
    write_journal("bunny-engine: ended by an exception that nothing caught\n");
    std::abort();
  });
  return true;
}

void write_journal(const std::string& text) {
  for (size_t at = 0; at < text.size();) {
    const ssize_t size = write(journal, text.data() + at, text.size() - at);
    if (size < 0 && errno == EINTR) continue;
    if (size <= 0) return;
    at += static_cast<size_t>(size);
  }
}
