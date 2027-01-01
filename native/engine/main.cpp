#include <cstring>
#include <iostream>

#include <nlohmann/json.hpp>

#include "build-info.h"

int main(int argc, char ** argv) {
    if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
        std::cout << nlohmann::ordered_json{{"engine", 1}, {"llama", llama_commit()}}.dump() << "\n";
        return 0;
    }
    std::cerr << "usage: bunny-engine --version\n";
    return 2;
}
