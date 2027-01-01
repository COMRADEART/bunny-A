cmake_minimum_required(VERSION 3.25)
project(bunny-engine C CXX)

# scripts/build-engine.mjs passes the checked llama.cpp source and its commit.
if(NOT LLAMA_SOURCE_DIR)
  message(FATAL_ERROR "Build with: npm run build:engine")
endif()

option(BUNNY_ENGINE_TESTS "Build the C++ tests of the engine" OFF)

# One program with no llama or ggml libraries beside it.
set(BUILD_SHARED_LIBS OFF)
set(LLAMA_BUILD_COMMON ON)
set(LLAMA_BUILD_TESTS OFF)
set(LLAMA_BUILD_TOOLS OFF)
set(LLAMA_BUILD_EXAMPLES OFF)
set(LLAMA_BUILD_SERVER OFF)
set(LLAMA_BUILD_APP OFF)
# The pinned commit is a release, not a development build.
set(LLAMA_BUILD_IS_DEV OFF)
# Nothing from Homebrew ends up in the program.
set(LLAMA_OPENSSL OFF)
set(GGML_OPENMP OFF)
# The Metal source goes into the program and is compiled when it runs, so no Metal toolchain is needed.
set(GGML_METAL ON)
set(GGML_METAL_EMBED_LIBRARY ON)
# SYSTEM: our warnings are about our own files, not about its headers.
add_subdirectory(${LLAMA_SOURCE_DIR} llama.cpp EXCLUDE_FROM_ALL SYSTEM)

# Our own files, for the program and for the tests.
add_library(engine-core STATIC protocol.cpp question.cpp answer.cpp journal.cpp disk_cache.cpp runner.cpp scheduler.cpp)
target_compile_features(engine-core PUBLIC cxx_std_17)
target_compile_options(engine-core PRIVATE -Wall -Wextra)
target_link_libraries(engine-core PUBLIC llama-common llama)

add_executable(bunny-engine main.cpp)
target_compile_options(bunny-engine PRIVATE -Wall -Wextra)
target_link_libraries(bunny-engine PRIVATE engine-core)
set_target_properties(bunny-engine PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR})

if(BUNNY_ENGINE_TESTS)
  enable_testing()
  foreach(name scheduler protocol answer disk_cache runner)
    add_executable(${name}-test tests/${name}_test.cpp)
    target_compile_options(${name}-test PRIVATE -Wall -Wextra)
    target_link_libraries(${name}-test PRIVATE engine-core)
  endforeach()
  foreach(name answer runner)
    target_compile_definitions(${name}-test PRIVATE TEMPLATES="${LLAMA_SOURCE_DIR}/models/templates")
  endforeach()
  # runner-test needs the tiny model; engine.test.mjs checks that file and then runs it.
  foreach(name scheduler protocol answer disk_cache)
    add_test(NAME ${name} COMMAND ${name}-test)
  endforeach()
endif()
