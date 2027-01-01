#include "disk_cache.h"

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cstring>
#include <set>
#include <tuple>
#include <utility>

namespace fs = std::filesystem;

namespace {

constexpr char MAGIC[8] = {'B', 'N', 'D', 'C', '0', '0', '0', '1'};
constexpr size_t MAX_META_BYTES = size_t{64} << 20;

struct Hash128 {
  uint64_t lo = 0;
  uint64_t hi = 0;
  bool operator==(const Hash128& other) const { return lo == other.lo && hi == other.hi; }
  bool operator!=(const Hash128& other) const { return !(*this == other); }
};

uint64_t rotl64(uint64_t value, int shift) {
  return (value << shift) | (value >> (64 - shift));
}

// Fast streaming 128-bit integrity checksum over byte blocks (pure C++17, no external dependencies).
class Hasher {
 public:
  void update(const void* data, size_t size) {
    const auto* bytes = static_cast<const uint8_t*>(data);
    total_ += size;
    while (size >= 8) {
      uint64_t lane;
      std::memcpy(&lane, bytes, 8);
      mix(lane);
      bytes += 8;
      size -= 8;
    }
    if (size > 0) {
      uint64_t tail = 0;
      std::memcpy(&tail, bytes, size);
      tail ^= uint64_t{size} << 56;
      mix(tail);
    }
  }

  Hash128 finish() const {
    uint64_t a = a_ ^ total_;
    uint64_t b = b_ ^ rotl64(total_, 27);
    a ^= a >> 30;
    a *= 0xbf58476d1ce4e5b9ULL;
    a ^= a >> 27;
    a *= 0x94d049bb133111ebULL;
    a ^= a >> 31;
    b ^= b >> 30;
    b *= 0xbf58476d1ce4e5b9ULL;
    b ^= b >> 27;
    b *= 0x94d049bb133111ebULL;
    b ^= b >> 31;
    return {a ^ rotl64(b, 17), b ^ rotl64(a, 29)};
  }

 private:
  void mix(uint64_t lane) {
    a_ ^= lane * 0x9e3779b185ebca87ULL;
    a_ = rotl64(a_, 31) * 0xc2b2ae3d27d4eb4fULL;
    b_ ^= (lane + 0x165667b19e3779f9ULL) * 0x14020a57acced8b7ULL;
    b_ = rotl64(b_, 29) * 0x9e3779b185ebca87ULL;
    a_ ^= b_ >> 23;
    b_ ^= a_ >> 19;
  }

  uint64_t a_ = 0x243f6a8885a308d3ULL;
  uint64_t b_ = 0x13198a2e03707344ULL;
  uint64_t total_ = 0;
};

bool is_regular_no_follow(const fs::path& path, struct stat& st) {
  return lstat(path.c_str(), &st) == 0 && S_ISREG(st.st_mode);
}

int64_t mtime_ns(const struct stat& st) {
#if defined(__APPLE__)
  return int64_t{st.st_mtimespec.tv_sec} * 1000000000LL + st.st_mtimespec.tv_nsec;
#else
  return int64_t{st.st_mtim.tv_sec} * 1000000000LL + st.st_mtim.tv_nsec;
#endif
}

int64_t now_ns() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

bool expired(const struct stat& st, std::chrono::hours max_age, int64_t now) {
  const int64_t limit = std::chrono::duration_cast<std::chrono::nanoseconds>(max_age).count();
  return now - mtime_ns(st) > limit;
}

bool hash_file(const fs::path& path, uint64_t& size_out, Hash128& hash_out) {
  const int fd = open(path.c_str(), O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return false;
  struct stat st{};
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
    close(fd);
    return false;
  }
  Hasher hasher;
  std::vector<uint8_t> buffer(64 * 1024);
  uint64_t total = 0;
  for (;;) {
    const ssize_t got = read(fd, buffer.data(), buffer.size());
    if (got < 0 && errno == EINTR) continue;
    if (got < 0) {
      close(fd);
      return false;
    }
    if (got == 0) break;
    hasher.update(buffer.data(), static_cast<size_t>(got));
    total += static_cast<uint64_t>(got);
  }
  close(fd);
  size_out = total;
  hash_out = hasher.finish();
  return true;
}

bool write_all_fd(int fd, const void* data, size_t size) {
  const auto* bytes = static_cast<const uint8_t*>(data);
  for (size_t at = 0; at < size;) {
    const ssize_t put = write(fd, bytes + at, size - at);
    if (put < 0 && errno == EINTR) continue;
    if (put <= 0) return false;
    at += static_cast<size_t>(put);
  }
  return true;
}

struct Meta {
  std::string key;
  uint64_t state_size = 0;
  Hash128 state_hash;
  std::vector<int32_t> tokens;
};

template <typename T>
void append_pod(std::vector<uint8_t>& out, const T& value) {
  const size_t at = out.size();
  out.resize(at + sizeof(T));
  std::memcpy(out.data() + at, &value, sizeof(T));
}

template <typename T>
bool read_pod(const std::vector<uint8_t>& in, size_t& at, T& value) {
  if (in.size() - at < sizeof(T)) return false;
  std::memcpy(&value, in.data() + at, sizeof(T));
  at += sizeof(T);
  return true;
}

bool write_meta(const fs::path& path, const Meta& meta) {
  std::vector<uint8_t> bytes;
  bytes.reserve(64 + meta.key.size() + meta.tokens.size() * sizeof(int32_t));
  bytes.insert(bytes.end(), std::begin(MAGIC), std::end(MAGIC));
  const auto key_len = static_cast<uint32_t>(meta.key.size());
  append_pod(bytes, key_len);
  bytes.insert(bytes.end(), meta.key.begin(), meta.key.end());
  append_pod(bytes, meta.state_size);
  append_pod(bytes, meta.state_hash.lo);
  append_pod(bytes, meta.state_hash.hi);
  const auto token_count = static_cast<uint32_t>(meta.tokens.size());
  append_pod(bytes, token_count);
  if (token_count > 0) {
    const size_t at = bytes.size();
    bytes.resize(at + size_t{token_count} * sizeof(int32_t));
    std::memcpy(bytes.data() + at, meta.tokens.data(), size_t{token_count} * sizeof(int32_t));
  }
  Hasher hasher;
  hasher.update(bytes.data(), bytes.size());
  const Hash128 digest = hasher.finish();
  append_pod(bytes, digest.lo);
  append_pod(bytes, digest.hi);

  const int fd = open(path.c_str(), O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0600);
  if (fd < 0) return false;
  const bool wrote = write_all_fd(fd, bytes.data(), bytes.size()) && fchmod(fd, 0600) == 0;
  const bool closed = close(fd) == 0;
  if (!wrote || !closed) {
    unlink(path.c_str());
    return false;
  }
  return true;
}

std::optional<Meta> read_meta(const fs::path& path, uint64_t& file_size_out) {
  const int fd = open(path.c_str(), O_RDONLY | O_NOFOLLOW);
  if (fd < 0) return std::nullopt;
  struct stat st{};
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0 || static_cast<size_t>(st.st_size) > MAX_META_BYTES) {
    close(fd);
    return std::nullopt;
  }
  const auto size = static_cast<size_t>(st.st_size);
  if (size < sizeof(MAGIC) + sizeof(uint32_t) + sizeof(uint64_t) * 3 + sizeof(uint32_t) + sizeof(uint64_t) * 2) {
    close(fd);
    return std::nullopt;
  }
  std::vector<uint8_t> bytes(size);
  size_t total = 0;
  while (total < size) {
    const ssize_t got = read(fd, bytes.data() + total, size - total);
    if (got < 0 && errno == EINTR) continue;
    if (got <= 0) {
      close(fd);
      return std::nullopt;
    }
    total += static_cast<size_t>(got);
  }
  close(fd);

  if (std::memcmp(bytes.data(), MAGIC, sizeof(MAGIC)) != 0) return std::nullopt;
  const size_t payload_size = bytes.size() - sizeof(uint64_t) * 2;
  Hasher hasher;
  hasher.update(bytes.data(), payload_size);
  const Hash128 expected = hasher.finish();
  Hash128 stored{};
  size_t trailer = payload_size;
  if (!read_pod(bytes, trailer, stored.lo) || !read_pod(bytes, trailer, stored.hi) || stored != expected) return std::nullopt;

  size_t at = sizeof(MAGIC);
  uint32_t key_len = 0;
  if (!read_pod(bytes, at, key_len) || payload_size - at < key_len) return std::nullopt;
  Meta meta;
  meta.key.assign(reinterpret_cast<const char*>(bytes.data() + at), key_len);
  at += key_len;
  uint32_t token_count = 0;
  if (!read_pod(bytes, at, meta.state_size) || !read_pod(bytes, at, meta.state_hash.lo) ||
      !read_pod(bytes, at, meta.state_hash.hi) || !read_pod(bytes, at, token_count))
    return std::nullopt;
  if (payload_size - at != size_t{token_count} * sizeof(int32_t)) return std::nullopt;
  meta.tokens.resize(token_count);
  if (token_count > 0) std::memcpy(meta.tokens.data(), bytes.data() + at, size_t{token_count} * sizeof(int32_t));
  file_size_out = size;
  return meta;
}

size_t common_beginning(const std::vector<int32_t>& a, const std::vector<int32_t>& b) {
  return static_cast<size_t>(std::mismatch(a.begin(), a.begin() + std::min(a.size(), b.size()), b.begin()).first - a.begin());
}

bool ends_with(const std::string& text, const std::string& suffix) {
  return text.size() >= suffix.size() && text.compare(text.size() - suffix.size(), suffix.size(), suffix) == 0;
}

void remove_entry(const fs::path& dir, const std::string& stem) {
  std::error_code ec;
  fs::remove(dir / (stem + ".meta"), ec);
  fs::remove(dir / (stem + ".state"), ec);
}

void touch(const fs::path& path) {
  utimensat(AT_FDCWD, path.c_str(), nullptr, AT_SYMLINK_NOFOLLOW);
}

}  // namespace

DiskCache::DiskCache(fs::path dir, std::string key, uint64_t max_bytes, std::chrono::hours max_age)
    : dir_(std::move(dir)), key_(std::move(key)), max_bytes_(max_bytes), max_age_(max_age) {
  ensure_dir();
}

void DiskCache::ensure_dir() const {
  std::error_code ec;
  fs::create_directories(dir_, ec);
  if (!ec) chmod(dir_.c_str(), 0700);
}

fs::path DiskCache::begin(const std::vector<int32_t>& tokens) {
  ensure_dir();
  for (int attempt = 0; attempt < 64; ++attempt) {
    const std::string id = std::to_string(getpid()) + "-" + std::to_string(now_ns()) + "-" + std::to_string(++next_id_);
    const fs::path tmp = dir_ / (id + ".tmp");
    const int fd = open(tmp.c_str(), O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0600);
    if (fd >= 0) {
      fchmod(fd, 0600);
      close(fd);
      pending_[tmp] = tokens;
      return tmp;
    }
    if (errno != EEXIST) break;
  }
  return {};
}

void DiskCache::commit(const fs::path& temporary) {
  const auto found = pending_.find(temporary);
  if (found == pending_.end()) {
    std::error_code ec;
    fs::remove(temporary, ec);
    return;
  }
  std::vector<int32_t> tokens = std::move(found->second);
  pending_.erase(found);

  const std::string name = temporary.filename().string();
  if (!ends_with(name, ".tmp") || temporary.parent_path() != dir_) {
    std::error_code ec;
    fs::remove(temporary, ec);
    return;
  }
  const std::string stem = name.substr(0, name.size() - 4);
  const fs::path state = dir_ / (stem + ".state");
  const fs::path meta_tmp = dir_ / (stem + ".meta.tmp");
  const fs::path meta_path = dir_ / (stem + ".meta");

  auto abort_commit = [&] {
    std::error_code ec;
    fs::remove(temporary, ec);
    fs::remove(meta_tmp, ec);
    fs::remove(state, ec);
    fs::remove(meta_path, ec);
  };

  uint64_t state_size = 0;
  Hash128 state_hash{};
  if (!hash_file(temporary, state_size, state_hash) || state_size == 0) {
    abort_commit();
    return;
  }
  chmod(temporary.c_str(), 0600);

  Meta meta{key_, state_size, state_hash, std::move(tokens)};
  if (!write_meta(meta_tmp, meta)) {
    abort_commit();
    return;
  }
  std::error_code ec;
  fs::rename(temporary, state, ec);
  if (ec) {
    abort_commit();
    return;
  }
  chmod(state.c_str(), 0600);
  fs::rename(meta_tmp, meta_path, ec);
  if (ec) {
    abort_commit();
    return;
  }
  chmod(meta_path.c_str(), 0600);
  sweep();
}

std::optional<Saved> DiskCache::best(const std::vector<int32_t>& tokens, size_t at_least) {
  if (tokens.empty() || at_least == 0) return std::nullopt;
  struct stat dir_st{};
  if (lstat(dir_.c_str(), &dir_st) != 0 || !S_ISDIR(dir_st.st_mode)) return std::nullopt;

  struct Candidate {
    size_t match;
    int64_t used_ns;
    std::string stem;
    fs::path meta_path;
    fs::path state_path;
    Meta meta;
  };
  std::vector<Candidate> candidates;
  const int64_t now = now_ns();

  std::error_code ec;
  for (const auto& entry : fs::directory_iterator(dir_, ec)) {
    if (ec) break;
    const std::string name = entry.path().filename().string();
    if (!ends_with(name, ".meta")) continue;
    struct stat meta_st{};
    if (!is_regular_no_follow(entry.path(), meta_st) || expired(meta_st, max_age_, now)) continue;
    const std::string stem = name.substr(0, name.size() - 5);
    const fs::path state_path = dir_ / (stem + ".state");
    struct stat state_st{};
    if (!is_regular_no_follow(state_path, state_st) || expired(state_st, max_age_, now)) continue;

    uint64_t meta_size = 0;
    std::optional<Meta> meta = read_meta(entry.path(), meta_size);
    if (!meta || meta->key != key_) continue;
    if (static_cast<uint64_t>(state_st.st_size) != meta->state_size) continue;
    const size_t match = common_beginning(meta->tokens, tokens);
    if (match < at_least) continue;
    candidates.push_back({match, std::min(mtime_ns(meta_st), mtime_ns(state_st)), stem, entry.path(), state_path, std::move(*meta)});
  }

  std::sort(candidates.begin(), candidates.end(), [](const Candidate& a, const Candidate& b) {
    if (a.match != b.match) return a.match > b.match;
    if (a.used_ns != b.used_ns) return a.used_ns > b.used_ns;
    return a.stem < b.stem;
  });

  for (auto& c : candidates) {
    uint64_t actual_size = 0;
    Hash128 actual_hash{};
    if (!hash_file(c.state_path, actual_size, actual_hash)) continue;
    if (actual_size != c.meta.state_size || actual_hash != c.meta.state_hash) continue;
    touch(c.meta_path);
    touch(c.state_path);
    return Saved{std::move(c.state_path), std::move(c.meta.tokens)};
  }
  return std::nullopt;
}

void DiskCache::remove(const fs::path& state_file) {
  if (state_file.parent_path() != dir_) return;
  const std::string name = state_file.filename().string();
  if (!ends_with(name, ".state")) return;
  remove_entry(dir_, name.substr(0, name.size() - 6));
}

void DiskCache::sweep() {
  struct stat dir_st{};
  if (lstat(dir_.c_str(), &dir_st) != 0 || !S_ISDIR(dir_st.st_mode)) return;
  chmod(dir_.c_str(), 0700);

  std::set<std::string> metas;
  std::set<std::string> states;
  std::error_code ec;
  for (const auto& entry : fs::directory_iterator(dir_, ec)) {
    if (ec) break;
    const fs::path path = entry.path();
    const std::string name = path.filename().string();
    struct stat st{};
    if (lstat(path.c_str(), &st) != 0) continue;
    if (!S_ISREG(st.st_mode)) {
      if (S_ISDIR(st.st_mode)) fs::remove_all(path, ec);
      else fs::remove(path, ec);
      continue;
    }
    if (ends_with(name, ".meta")) {
      metas.insert(name.substr(0, name.size() - 5));
    } else if (ends_with(name, ".state")) {
      states.insert(name.substr(0, name.size() - 6));
    } else {
      fs::remove(path, ec);
    }
  }

  for (const std::string& stem : metas) {
    if (!states.count(stem)) remove_entry(dir_, stem);
  }
  for (const std::string& stem : states) {
    if (!metas.count(stem)) remove_entry(dir_, stem);
  }

  struct Live {
    std::string stem;
    int64_t used_ns;
    uint64_t bytes;
  };
  std::vector<Live> live;
  uint64_t total_bytes = 0;
  const int64_t now = now_ns();

  for (const std::string& stem : metas) {
    if (!states.count(stem)) continue;
    const fs::path meta_path = dir_ / (stem + ".meta");
    const fs::path state_path = dir_ / (stem + ".state");
    struct stat meta_st{};
    struct stat state_st{};
    if (!is_regular_no_follow(meta_path, meta_st) || !is_regular_no_follow(state_path, state_st)) {
      remove_entry(dir_, stem);
      continue;
    }
    if (expired(meta_st, max_age_, now) || expired(state_st, max_age_, now)) {
      remove_entry(dir_, stem);
      continue;
    }
    uint64_t meta_size = 0;
    std::optional<Meta> meta = read_meta(meta_path, meta_size);
    if (!meta || meta->key != key_) {
      remove_entry(dir_, stem);
      continue;
    }
    uint64_t actual_size = 0;
    Hash128 actual_hash{};
    if (!hash_file(state_path, actual_size, actual_hash) || actual_size != meta->state_size || actual_hash != meta->state_hash) {
      remove_entry(dir_, stem);
      continue;
    }
    chmod(meta_path.c_str(), 0600);
    chmod(state_path.c_str(), 0600);
    const uint64_t bytes = meta_size + actual_size;
    total_bytes += bytes;
    live.push_back({stem, std::min(mtime_ns(meta_st), mtime_ns(state_st)), bytes});
  }

  std::sort(live.begin(), live.end(), [](const Live& a, const Live& b) {
    return std::tie(a.used_ns, a.stem) < std::tie(b.used_ns, b.stem);
  });
  for (const Live& entry : live) {
    if (total_bytes <= max_bytes_) break;
    remove_entry(dir_, entry.stem);
    total_bytes -= entry.bytes;
  }
}
