// A deliberately tiny test harness. TEST registers a case; CHECK and CHECK_EQ record a failure and go on;
// REQUIRE records a failure and ends the case. run() executes every case whose name contains a filter, in
// registration order, and reports anything a case throws as a failure of that case.
#pragma once

#include <exception>
#include <iostream>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

namespace check {

struct Case {
  const char *name;
  void (*body)();
};

inline std::vector<Case> &registry() {
  static std::vector<Case> cases;
  return cases;
}

inline int &failures() {
  static int count = 0;
  return count;
}

// Static registration runs before main; running out of memory there ends the run, which is what a test wants.
struct Registrar {
  Registrar(const char *name, void (*body)()) noexcept {  // NOLINT(bugprone-exception-escape)
    registry().push_back({name, body});
  }
};

inline void fail(const char *file, int line, const std::string &what) {
  std::cerr << file << ":" << line << ": " << what << "\n";
  failures()++;
}

inline void expect(bool ok, const char *expression, const char *file, int line) {
  if (!ok) fail(file, line, std::string("CHECK(") + expression + ") failed");
}

template <typename Actual, typename Expected>
void expectEqual(const Actual &actual, const Expected &expected, const char *expression, const char *file, int line) {
  if (actual == expected) return;
  std::ostringstream message;
  message << "CHECK_EQ(" << expression << ")\n  actual:   " << actual << "\n  expected: " << expected;
  fail(file, line, message.str());
}

// Runs one case and reports whether it passed. Whatever the case throws fails that case, not the run.
inline bool runCase(const Case &c) {
  const int before = failures();
  try {
    c.body();
  } catch (const std::exception &e) {
    fail(c.name, 0, std::string("uncaught exception: ") + e.what());
  } catch (...) {
    fail(c.name, 0, "uncaught exception of a type not derived from std::exception");
  }
  return failures() == before;
}

// Runs the matching cases; returns the process exit code.
inline int run(std::string_view filter) {
  int ran = 0;
  for (const Case &c : registry()) {
    if (std::string_view(c.name).find(filter) == std::string_view::npos) continue;
    std::cout << (runCase(c) ? "ok   " : "FAIL ") << c.name << "\n" << std::flush;
    ran++;
  }
  std::cout << ran << " tests, " << failures() << " failed checks\n";
  return ran > 0 && failures() == 0 ? 0 : 1;
}

}  // namespace check

#define CHECK_CONCAT_INNER(a, b) a##b
#define CHECK_CONCAT(a, b) CHECK_CONCAT_INNER(a, b)

// A case is a class with one static member, registered by an object next to it. Both are in an unnamed namespace, so
// two files can hold a case on the same line. (A free `static` function reached only through a static object reads
// as dead code to static analysis: one false finding per case.)
#define TEST(name)                                                                                           \
  namespace {                                                                                                \
  struct CHECK_CONCAT(test_case_, __LINE__) {                                                                \
    static void body();                                                                                      \
  };                                                                                                         \
  const check::Registrar CHECK_CONCAT(test_registrar_, __LINE__)(name, &CHECK_CONCAT(test_case_, __LINE__)::body); \
  }                                                                                                          \
  void CHECK_CONCAT(test_case_, __LINE__)::body()

#define CHECK(expression) check::expect(static_cast<bool>(expression), #expression, __FILE__, __LINE__)
#define REQUIRE(expression)                                               \
  do {                                                                    \
    if (!(expression)) {                                                  \
      check::fail(__FILE__, __LINE__, "REQUIRE(" #expression ") failed"); \
      return;                                                             \
    }                                                                     \
  } while (false)
#define CHECK_EQ(actual, expected) \
  check::expectEqual((actual), (expected), #actual " == " #expected, __FILE__, __LINE__)
