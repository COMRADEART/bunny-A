// The program's log, and the only way to the real stderr. llama.cpp prints some things past its own log, among them texts of
// requests, so that stdout and stderr themselves lead nowhere while the program serves.
#pragma once

#include <string>

// Call it before any thread starts. Keeps stderr for write_journal and points file 1 and 2 to /dev/null for good. Also writes
// down why ggml or the C++ library ends the program. False: /dev/null cannot be opened.
bool open_journal();

// Never with the text of a request or an answer. Goes to stderr as long as open_journal was not called.
void write_journal(const std::string& text);
