# Builds ../../build/ports/gnomuschess-cpp and its unit tests next to it.
#   make test        unit tests (they read the shared fixtures in ../SPEC.md and ../fen-cases.txt)
#   make sanitize    the same under AddressSanitizer and UndefinedBehaviorSanitizer
#   make coverage    GCC + gcovr line and branch report; fails below 100% of lines
#   make tidy        clang-tidy with .clang-tidy
CXX ?= c++
WARNINGS := -Wall -Wextra -Wpedantic -Wconversion -Wsign-conversion -Wshadow -Werror
CXXFLAGS ?= -std=c++17 -O2 $(WARNINGS)
FIXTURES := -DGNOMUS_PORTS_DIR=\"$(abspath ..)\"
OUT := ../../build/ports
BIN := $(OUT)/gnomuschess-cpp
TESTS := $(OUT)/gnomuschess-cpp-tests
HEADERS := $(wildcard *.hpp)
TEST_SOURCES := $(wildcard tests/*.cpp)
TEST_HEADERS := $(wildcard tests/*.hpp)
SANITIZE := -std=c++17 -O1 -g $(WARNINGS) -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer
COVERAGE := -std=c++17 -O0 -g $(WARNINGS) --coverage -DGNOMUS_GCOV_DUMP

$(BIN): gnomuschess.cpp $(HEADERS)
	mkdir -p $(OUT)
	$(CXX) $(CXXFLAGS) -I. -o $@ gnomuschess.cpp

$(TESTS): $(TEST_SOURCES) $(TEST_HEADERS) $(HEADERS)
	mkdir -p $(OUT)
	$(CXX) $(CXXFLAGS) $(FIXTURES) -I. -Itests -o $@ $(TEST_SOURCES)

test: $(BIN) $(TESTS)
	$(TESTS)

sanitize:
	mkdir -p $(OUT)/sanitize
	$(CXX) $(SANITIZE) -I. -o $(OUT)/sanitize/gnomuschess gnomuschess.cpp
	$(CXX) $(SANITIZE) $(FIXTURES) -I. -Itests -o $(OUT)/sanitize/unit_tests $(TEST_SOURCES)
	$(OUT)/sanitize/unit_tests

coverage:
	rm -rf $(OUT)/coverage && mkdir -p $(OUT)/coverage
	$(CXX) $(COVERAGE) -I. -o $(OUT)/coverage/gnomuschess gnomuschess.cpp
	$(CXX) $(COVERAGE) $(FIXTURES) -I. -Itests -o $(OUT)/coverage/unit_tests $(TEST_SOURCES)
	$(OUT)/coverage/unit_tests
	$(OUT)/coverage/gnomuschess --perft 1 > /dev/null  # main, which only the binary runs
	gcovr --root . --exclude 'tests/.*' --exclude-throw-branches --exclude-unreachable-branches --exclude-noncode-lines --print-summary --fail-under-line 100 $(OUT)/coverage

tidy:
	clang-tidy --quiet gnomuschess.cpp $(TEST_SOURCES) -- -std=c++17 $(FIXTURES) -I. -Itests

clean:
	rm -rf $(BIN) $(TESTS) $(OUT)/sanitize $(OUT)/coverage

.PHONY: test sanitize coverage tidy clean
