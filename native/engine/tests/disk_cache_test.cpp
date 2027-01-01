// Checks of DiskCache: key isolation, corruption/temp cleanup, permissions, TTL, and LRU eviction.
#include "../disk_cache.h"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "check.h"

namespace fs = std::filesystem;

static fs::path temp_dir() {
  std::string tmpl = (fs::temp_directory_path() / "bunny-disk-cache-XXXXXX").string();
  std::vector<char> buf(tmpl.begin(), tmpl.end());
  buf.push_back('\0');
  char* made = mkdtemp(buf.data());
  CHECK(made != nullptr);
  return fs::path(made);
}

static void write_bytes(const fs::path& path, const std::string& content) {
  std::ofstream out(path, std::ios::binary | std::ios::trunc);
  out.write(content.data(), static_cast<std::streamsize>(content.size()));
  out.close();
}

static std::string read_bytes(const fs::path& path) {
  std::ifstream in(path, std::ios::binary);
  return std::string((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
}

static mode_t file_mode(const fs::path& path) {
  struct stat st{};
  CHECK(lstat(path.c_str(), &st) == 0);
  return st.st_mode & 0777;
}

static void set_mtime_ago(const fs::path& path, std::chrono::seconds ago) {
  const auto target = std::chrono::system_clock::now() - ago;
  const auto sec = std::chrono::duration_cast<std::chrono::seconds>(target.time_since_epoch()).count();
  struct timespec ts[2] = {{sec, 0}, {sec, 0}};
  CHECK(utimensat(AT_FDCWD, path.c_str(), ts, AT_SYMLINK_NOFOLLOW) == 0);
}

static size_t count_files(const fs::path& dir) {
  size_t n = 0;
  for (const auto& _ : fs::directory_iterator(dir)) {
    (void)_;
    ++n;
  }
  return n;
}

static void stores_finds_and_sets_permissions() {
  const fs::path root = temp_dir();
  const fs::path dir = root / "cache";
  DiskCache cache(dir, "digest-a\ncommit-1\n16384", 10 << 20, std::chrono::hours(24));
  CHECK(file_mode(dir) == 0700);

  const std::vector<int32_t> tokens = {10, 20, 30, 40, 50};
  const fs::path tmp = cache.begin(tokens);
  CHECK(!tmp.empty());
  CHECK(file_mode(tmp) == 0600);
  write_bytes(tmp, "STATE-DATA-ONE");
  // Before commit it is a temporary file and must never be returned.
  CHECK(!cache.best({10, 20, 30, 40, 50}, 3).has_value());

  cache.commit(tmp);
  CHECK(!fs::exists(tmp));
  const auto found = cache.best({10, 20, 30, 99}, 3);
  CHECK(found.has_value());
  CHECK(found->tokens == tokens);
  CHECK(read_bytes(found->file) == "STATE-DATA-ONE");
  CHECK(file_mode(found->file) == 0600);
  fs::path meta = found->file;
  meta.replace_extension(".meta");
  CHECK(file_mode(meta) == 0600);

  // Respects at_least threshold.
  CHECK(!cache.best({10, 20, 99}, 3).has_value());
  CHECK(cache.best({10, 20, 99}, 2).has_value());

  // Picks the longest matching prefix among multiple entries.
  const fs::path tmp2 = cache.begin({10, 20, 30, 40, 50, 60});
  write_bytes(tmp2, "STATE-DATA-LONGER");
  cache.commit(tmp2);
  const auto longer = cache.best({10, 20, 30, 40, 50, 60, 70}, 2);
  CHECK(longer.has_value() && read_bytes(longer->file) == "STATE-DATA-LONGER");

  fs::remove_all(root);
}

static void rejects_and_sweeps_other_key_damaged_and_temporary() {
  const fs::path root = temp_dir();
  const fs::path dir = root / "cache";

  // Write an entry under key A.
  {
    DiskCache a(dir, "digest-a\ncommit-1\n16384", 10 << 20, std::chrono::hours(24));
    const fs::path t = a.begin({1, 2, 3, 4});
    write_bytes(t, "KEY-A-STATE");
    a.commit(t);
  }

  // Open under key B: key A's entry is never returned.
  DiskCache b(dir, "digest-b\ncommit-1\n16384", 10 << 20, std::chrono::hours(24));
  CHECK(!b.best({1, 2, 3, 4}, 1).has_value());
  b.sweep();
  CHECK(count_files(dir) == 0);

  // Commit a valid entry, then corrupt its state bytes (same size) and add another with truncated meta, plus a leftover .tmp.
  const fs::path t1 = b.begin({1, 2, 3, 4});
  write_bytes(t1, "GOOD-CONTENT-1234");
  b.commit(t1);
  const auto saved1 = b.best({1, 2, 3, 4}, 1);
  CHECK(saved1.has_value());
  // Flip one byte in the middle of the .state file (keeping exact size).
  std::string corrupted = read_bytes(saved1->file);
  corrupted[5] ^= 0x01;
  write_bytes(saved1->file, corrupted);
  CHECK(!b.best({1, 2, 3, 4}, 1).has_value());

  // Damaged meta file + leftover temp file + orphan state file.
  const fs::path t2 = b.begin({5, 6, 7, 8});
  write_bytes(t2, "SECOND-CONTENT");
  b.commit(t2);
  const auto saved2 = b.best({5, 6, 7, 8}, 1);
  CHECK(saved2.has_value());
  fs::path meta2 = saved2->file;
  meta2.replace_extension(".meta");
  write_bytes(meta2, "BROKEN");

  const fs::path leftover = b.begin({9, 10, 11});
  write_bytes(leftover, "HALF-WRITTEN");
  write_bytes(dir / "orphan.state", "ORPHAN");

  CHECK(!b.best({5, 6, 7, 8}, 1).has_value());
  CHECK(!b.best({9, 10, 11}, 1).has_value());

  b.sweep();
  CHECK(count_files(dir) == 0);
  fs::remove_all(root);
}

static void evicts_unused_longest_above_limit() {
  const fs::path root = temp_dir();
  const fs::path dir = root / "cache";
  // Each entry is ~1000 bytes of state + ~80 bytes of meta (~1080 bytes). Cap at 2500 bytes -> holds 2 entries, not 3.
  DiskCache cache(dir, "k", 2500, std::chrono::hours(24));

  auto save = [&](std::vector<int32_t> tokens, char fill, std::chrono::seconds age) {
    const fs::path tmp = cache.begin(tokens);
    write_bytes(tmp, std::string(1000, fill));
    cache.commit(tmp);
    const auto saved = cache.best(tokens, 1);
    CHECK(saved.has_value());
    fs::path meta = saved->file;
    meta.replace_extension(".meta");
    set_mtime_ago(saved->file, age);
    set_mtime_ago(meta, age);
    return saved->file;
  };

  save({1, 1, 1}, 'A', std::chrono::seconds(300));
  save({2, 2, 2}, 'B', std::chrono::seconds(200));
  // Touch A via best() so B becomes the one unused longest.
  CHECK(cache.best({1, 1, 1}, 1).has_value());

  // Adding C pushes total over 2500 bytes -> B must be evicted, A and C stay.
  const fs::path tmp_c = cache.begin({3, 3, 3});
  write_bytes(tmp_c, std::string(1000, 'C'));
  cache.commit(tmp_c);

  CHECK(cache.best({1, 1, 1}, 1).has_value());
  CHECK(!cache.best({2, 2, 2}, 1).has_value());
  CHECK(cache.best({3, 3, 3}, 1).has_value());
  CHECK(count_files(dir) == 4);  // 2 entries * (.meta + .state)
  fs::remove_all(root);
}

static void expires_entries_older_than_max_age() {
  const fs::path root = temp_dir();
  const fs::path dir = root / "cache";
  DiskCache cache(dir, "k", 10 << 20, std::chrono::hours(24));

  const fs::path tmp = cache.begin({7, 8, 9});
  write_bytes(tmp, "AGING-STATE");
  cache.commit(tmp);
  const auto saved = cache.best({7, 8, 9}, 1);
  CHECK(saved.has_value());
  fs::path meta = saved->file;
  meta.replace_extension(".meta");

  // 23 hours old: still valid.
  set_mtime_ago(saved->file, std::chrono::hours(23));
  set_mtime_ago(meta, std::chrono::hours(23));
  CHECK(cache.best({7, 8, 9}, 1).has_value());

  // 25 hours old: never returned and deleted by sweep.
  set_mtime_ago(saved->file, std::chrono::hours(25));
  set_mtime_ago(meta, std::chrono::hours(25));
  CHECK(!cache.best({7, 8, 9}, 1).has_value());
  cache.sweep();
  CHECK(count_files(dir) == 0);
  fs::remove_all(root);
}

int main() {
  stores_finds_and_sets_permissions();
  rejects_and_sweeps_other_key_damaged_and_temporary();
  evicts_unused_longest_above_limit();
  expires_entries_older_than_max_age();
  return result();
}
