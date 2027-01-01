// The program: one thread reads lines, this one owns the model. The protocol is described in protocol.h.
#include <fcntl.h>
#include <unistd.h>

#include <condition_variable>
#include <csignal>
#include <cstring>
#include <iostream>
#include <memory>
#include <mutex>
#include <thread>

#include "build-info.h"
#include "journal.h"
#include "protocol.h"
#include "runner.h"

// The commands that were read and not carried out yet.
class Inbox {
 public:
  void put(Command command) {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      commands_.push_back(std::move(command));
    }
    changed_.notify_one();
  }

  void close() {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      closed_ = true;
    }
    changed_.notify_one();
  }

  struct Taken { std::vector<Command> commands; bool closed; };  // closed: nothing more will come
  Taken take(bool wait) {
    std::unique_lock<std::mutex> lock(mutex_);
    if (wait) changed_.wait(lock, [&] { return closed_ || !commands_.empty(); });
    Taken taken{std::move(commands_), closed_};
    commands_.clear();
    return taken;
  }

 private:
  std::mutex mutex_;
  std::condition_variable changed_;
  std::vector<Command> commands_;
  bool closed_ = false;
};

static void read_lines(Inbox& inbox) {
  LineSplitter splitter;
  const auto take = [&](const std::string& line, std::optional<ErrorCode> dropped) {
    if (!dropped) inbox.put(parse_command(line));
    else if (*dropped == ErrorCode::no_memory) inbox.put(BadCommand{std::nullopt, "There is not enough memory for this line.", *dropped});
    else inbox.put(BadCommand{std::nullopt, "A line may have at most 64 MiB."});
  };
  std::vector<char> buffer(1 << 16);
  for (;;) {
    const ssize_t size = read(STDIN_FILENO, buffer.data(), buffer.size());
    if (size < 0 && errno == EINTR) continue;
    if (size <= 0) break;
    splitter.add(buffer.data(), static_cast<size_t>(size), take);
  }
  inbox.close();
}

static bool write_all(int file, const std::string& text) {
  for (size_t at = 0; at < text.size();) {
    const ssize_t size = write(file, text.data() + at, text.size() - at);
    if (size < 0 && errno == EINTR) continue;
    if (size <= 0) return false;
    at += static_cast<size_t>(size);
  }
  return true;
}

static int serve() {
  // Only the protocol goes to the real output, and only our own log to the real stderr.
  const int output = fcntl(STDOUT_FILENO, F_DUPFD_CLOEXEC, STDERR_FILENO + 1);
  if (output < 0 || !open_journal()) return 1;
  std::signal(SIGPIPE, SIG_IGN);  // a Host that is gone is noticed below, and the model is closed properly

  // Shared with a thread that may still wait for input when this one is done.
  const auto inbox = std::make_shared<Inbox>();
  std::thread([inbox] { read_lines(*inbox); }).detach();

  bool listening = true;
  Runner runner([&](const json& event) { listening = listening && write_all(output, to_line(event)); });
  while (listening) {
    const Inbox::Taken taken = inbox->take(/* wait */ !runner.busy());
    for (const Command& command : taken.commands) runner.handle(command);
    if (taken.closed) break;
    runner.step();
  }
  return 0;
}

int main(int argc, char** argv) {
  if (argc == 1) return serve();
  if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
    std::cout << json{{"engine", 1}, {"llama", llama_commit()}}.dump() << "\n";
    return 0;
  }
  std::cerr << "usage: bunny-engine [--version]\n";
  return 2;
}
