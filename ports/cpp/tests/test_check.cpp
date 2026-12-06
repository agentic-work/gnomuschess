// The test harness itself: what REQUIRE expands to, and how a case that throws is reported.
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>

#include "check.hpp"

namespace {

// Sends std::cerr to a string for as long as it lives, so a harness test can read what a failing case reports.
class CapturedErrors {
 public:
  CapturedErrors() : previous_(std::cerr.rdbuf(captured_.rdbuf())) {}
  // rdbuf throws only for a stream with exceptions enabled, which std::cerr never has here.
  ~CapturedErrors() { std::cerr.rdbuf(previous_); }  // NOLINT(bugprone-exception-escape)
  CapturedErrors(const CapturedErrors &) = delete;
  CapturedErrors &operator=(const CapturedErrors &) = delete;
  CapturedErrors(CapturedErrors &&) = delete;
  CapturedErrors &operator=(CapturedErrors &&) = delete;

  [[nodiscard]] std::string text() const { return captured_.str(); }

 private:
  std::ostringstream captured_;
  std::streambuf *previous_;
};

// Runs one case as run() would and reports whether it passed, leaving the suite's failure count as it was.
bool passesAlone(const check::Case &probe) {
  const int before = check::failures();
  const bool passed = check::runCase(probe);
  check::failures() = before;
  return passed;
}

bool reachedElse = false;

void requireThenElse(bool condition) {
  if (condition)
    REQUIRE(true);
  else
    reachedElse = true;
}

}  // namespace

TEST("REQUIRE: is one statement, so an else after it belongs to the if around it") {
  reachedElse = false;
  requireThenElse(false);
  CHECK(reachedElse);
}

TEST("run: a case that throws a std::exception fails with its message") {
  const CapturedErrors errors;
  const bool passed = passesAlone({"throws", [] { throw std::runtime_error("boom"); }});
  CHECK(!passed);
  CHECK(errors.text().find("uncaught exception: boom") != std::string::npos);
}

TEST("run: a case that throws something other than a std::exception fails that case instead of the run") {
  const CapturedErrors errors;
  // An int is the point of the case: the harness must survive a throw no std::exception handler catches.
  const bool passed = passesAlone({"throws an int", [] { throw 42; }});  // NOLINT(bugprone-std-exception-baseclass)
  CHECK(!passed);
  CHECK(errors.text().find("uncaught exception of a type not derived from std::exception") != std::string::npos);
}

TEST("run: a case with no failed check passes") {
  CHECK(passesAlone({"empty", [] {}}));
}
