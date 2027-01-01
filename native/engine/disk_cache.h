// Saved slot states on disk: one state file from llama.cpp with our own small header beside it.
// Only entries with the matching key, intact checksums, and within the age limit are ever returned.
#pragma once

#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <map>
#include <optional>
#include <string>
#include <vector>

struct Saved {
  std::filesystem::path file;
  std::vector<int32_t> tokens;
};

class DiskCache {
 public:
  // `key` identifies the model file digest, the llama.cpp commit and the size of a place.
  DiskCache(std::filesystem::path dir, std::string key, uint64_t max_bytes, std::chrono::hours max_age);

  // Best intact entry for this key with a common prefix of at least `at_least` tokens.
  // Refreshes the entry's timestamp so LRU eviction keeps recently used conversations.
  std::optional<Saved> best(const std::vector<int32_t>& tokens, size_t at_least);

  // Creates a 0600 temporary path for llama_state_seq_save_file and remembers its tokens until commit().
  std::filesystem::path begin(const std::vector<int32_t>& tokens);

  // Publishes a completed temporary file (0600), writes its metadata, and enforces the size and age limits.
  void commit(const std::filesystem::path& temporary);

  // Removes a state file and its metadata, e.g. if llama.cpp rejects it on load.
  void remove(const std::filesystem::path& state_file);

  // Deletes foreign keys, damaged or orphan entries, leftover temporary files, expired entries, and
  // the least-recently-used entries above max_bytes.
  void sweep();

 private:
  void ensure_dir() const;

  std::filesystem::path dir_;
  std::string key_;
  uint64_t max_bytes_;
  std::chrono::hours max_age_;
  uint64_t next_id_ = 0;
  std::map<std::filesystem::path, std::vector<int32_t>> pending_;
};
