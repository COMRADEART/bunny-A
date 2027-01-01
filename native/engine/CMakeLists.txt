cmake_minimum_required(VERSION 3.24)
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
add_subdirectory(${LLAMA_SOURCE_DIR} llama.cpp EXCLUDE_FROM_ALL)

add_executable(bunny-engine main.cpp)
target_compile_features(bunny-engine PRIVATE cxx_std_17)
target_compile_options(bunny-engine PRIVATE -Wall -Wextra)
# Everything of both libraries goes in, although main.cpp calls little of them yet: a static library that nothing calls is
# left out by the linker, and then neither the link nor the embedded Metal source would be proved.
target_link_libraries(bunny-engine PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,llama,llama-common>")
set_target_properties(bunny-engine PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR})

if(BUNNY_ENGINE_TESTS)
  enable_testing()
  # Without llama.cpp: the scheduler is checked with no model.
  add_executable(scheduler-test tests/scheduler_test.cpp scheduler.cpp)
  target_compile_features(scheduler-test PRIVATE cxx_std_17)
  target_compile_options(scheduler-test PRIVATE -Wall -Wextra)
  add_test(NAME scheduler COMMAND scheduler-test)
endif()
