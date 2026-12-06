# The C++ port: header-only rules, engine and agent runner, the gnomuschess binary (gnomuschess.cpp) and a
# dependency-free unit test binary (tests/). `ctest` runs the unit tests and the perft subset.
#   cmake -S ports/cpp -B build/cpp [-DGNOMUS_SANITIZE=ON] [-DGNOMUS_COVERAGE=ON]
cmake_minimum_required(VERSION 3.16)
project(gnomuschess CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

option(GNOMUS_SANITIZE "Build with AddressSanitizer and UndefinedBehaviorSanitizer (GCC or Clang)" OFF)
option(GNOMUS_COVERAGE "Instrument for coverage: gcov with GCC, source-based with Clang" OFF)

add_library(gnomus_headers INTERFACE)
target_include_directories(gnomus_headers INTERFACE ${CMAKE_CURRENT_SOURCE_DIR})

add_library(gnomus_build_flags INTERFACE)
if(MSVC)
  target_compile_options(gnomus_build_flags INTERFACE /W4 /WX /permissive- /utf-8)
else()
  target_compile_options(gnomus_build_flags INTERFACE
    -Wall -Wextra -Wpedantic -Wconversion -Wsign-conversion -Wshadow -Werror)
endif()
if(GNOMUS_SANITIZE)
  target_compile_options(gnomus_build_flags INTERFACE
    -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer)
  target_link_options(gnomus_build_flags INTERFACE -fsanitize=address,undefined)
endif()
if(GNOMUS_COVERAGE)
  if(CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
    target_compile_options(gnomus_build_flags INTERFACE --coverage -O0)
    target_link_options(gnomus_build_flags INTERFACE --coverage)
  else()
    target_compile_options(gnomus_build_flags INTERFACE -fprofile-instr-generate -fcoverage-mapping -O0)
    target_link_options(gnomus_build_flags INTERFACE -fprofile-instr-generate)
  endif()
endif()

add_executable(gnomuschess gnomuschess.cpp)
target_link_libraries(gnomuschess PRIVATE gnomus_headers gnomus_build_flags)

file(GLOB GNOMUS_TEST_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/tests/*.cpp)
add_executable(unit_tests ${GNOMUS_TEST_SOURCES})
target_include_directories(unit_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/tests)
# The unit tests read the shared perft table and FEN cases from ports/.
target_compile_definitions(unit_tests PRIVATE GNOMUS_PORTS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/..")
target_link_libraries(unit_tests PRIVATE gnomus_headers gnomus_build_flags)

enable_testing()
add_test(NAME unit COMMAND unit_tests)
add_test(NAME perft COMMAND unit_tests perft)
add_test(NAME binary COMMAND gnomuschess --perft 2)
# The whole output, as the conformance gate compares it: "4000" or "400 nodes" must not pass.
set_tests_properties(binary PROPERTIES PASS_REGULAR_EXPRESSION "^400\n$")
