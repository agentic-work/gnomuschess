// Agent processes: argument quoting, output limits, and runCommand against this test binary as the child.
#include <chrono>
#include <filesystem>
#include <sstream>
#include <string>
#include <vector>

#include "check.hpp"
#include "process.hpp"
#include "support.hpp"

#ifndef _WIN32
#include <fcntl.h>
#include <sys/resource.h>
#include <unistd.h>
#endif

using gnomus::RunLimits;
using gnomus::RunResult;
using std::chrono::milliseconds;

namespace {

constexpr RunLimits QUICK{std::chrono::seconds(1), milliseconds(200), gnomus::MEBIBYTE};

RunResult runChild(const std::vector<std::string> &childArgs, const RunLimits &limits = gnomus::AGENT_LIMITS) {
  std::vector<std::string> argv{support::selfExe(), "--child"};
  argv.insert(argv.end(), childArgs.begin(), childArgs.end());
  return gnomus::runCommand(argv, gnomus::insideVariables(), limits);
}

}  // namespace

TEST("quoteWinArg: CommandLineToArgvW quoting") {
  struct Row {
    const char *arg;
    const char *quoted;
  };
  const std::vector<Row> table = {
    {"plain", R"("plain")"},
    {"", R"("")"},
    {R"(a b "c" d\\)", R"("a b \"c\" d\\\\")"},
    {"x\\\"y\\z\nw", "\"x\\\\\\\"y\\z\nw\""},
    {R"(C:\path with space\)", R"("C:\path with space\\")"},
  };
  for (const Row &row : table) CHECK_EQ(gnomus::quoteWinArg(row.arg), std::string(row.quoted));
}

TEST("quoteWinCommandLine: every argument quoted, joined by single spaces") {
  const std::string commandLine = gnomus::quoteWinCommandLine({R"(C:\a b\x.exe)", "--child", ""});
  const std::string expected = R"("C:\a b\x.exe" "--child" "")";  // outside CHECK_EQ: MSVC cannot stringize \x
  CHECK_EQ(commandLine, expected);
}

TEST("OutputSink: stdout before stderr, and each stream has its own limit") {
  gnomus::OutputSink sink(4);
  sink.append(gnomus::OutputSink::STDERR, "err");
  sink.append(gnomus::OutputSink::STDOUT, "out");
  CHECK_EQ(sink.combined(), std::string("outerr"));
  CHECK(!sink.overflowed());
  sink.append(gnomus::OutputSink::STDOUT, "12");
  CHECK_EQ(sink.combined(), std::string("out1err"));
  CHECK(sink.overflowed());
  sink.append(gnomus::OutputSink::STDERR, "more");
  CHECK_EQ(sink.combined(), std::string("out1errm"));
}

TEST("runCommand: stdout comes before stderr, never interleaved") {
  const RunResult r = runChild({"streams"});
  CHECK_EQ(r.output, std::string("to stdout\nto stderr\n"));
  CHECK_EQ(r.failure, std::string());
}

TEST("runCommand: the child runs in a fresh empty folder that is removed afterwards") {
  const RunResult r = runChild({"probe"});
  std::istringstream lines(r.output);
  std::string where;
  std::string entries;
  std::getline(lines, where);
  std::getline(lines, entries);
  CHECK(where.find("gnomus-agent-") != std::string::npos);
  CHECK_EQ(entries, std::string("0"));
  std::error_code error;
  CHECK(!std::filesystem::exists(gnomus::pathFromUtf8(where), error));
}

TEST("runCommand: the listed variables are removed from the child's environment, others kept") {
  const support::ScopedEnv inside("CLAUDECODE", "1");
  const support::ScopedEnv kept("GNOMUS_TEST_KEPT", "yes");
  const support::ScopedEnv longer("CLAUDECODE_GNOMUS_TEST", "kept");  // shares only a prefix with CLAUDECODE
  CHECK_EQ(runChild({"env", "CLAUDECODE"}).output, std::string("[]\n"));
  CHECK_EQ(runChild({"env", "GNOMUS_TEST_KEPT"}).output, std::string("[yes]\n"));
  CHECK_EQ(runChild({"env", "CLAUDECODE_GNOMUS_TEST"}).output, std::string("[kept]\n"));
}

TEST("runCommand: a non-zero exit is no failure, and the output is kept") {
  const RunResult r = runChild({"move-and-exit", "7"});
  CHECK_EQ(r.output, std::string("MOVE: e4\n"));
  CHECK_EQ(r.failure, std::string());
}

#ifndef _WIN32
// Every file descriptor in use: the output pipes cannot be made, which is a failure with the reason, not a crash.
TEST("runCommand: a pipe that cannot be made is a failure with the system's reason") {
  rlimit saved{};
  CHECK(getrlimit(RLIMIT_NOFILE, &saved) == 0);
  rlimit low = saved;
  low.rlim_cur = 256;
  CHECK(setrlimit(RLIMIT_NOFILE, &low) == 0);
  std::vector<int> held;
  for (int fd = open("/dev/null", O_RDONLY); fd >= 0; fd = open("/dev/null", O_RDONLY)) held.push_back(fd);
  const RunResult r = gnomus::runCommand({"/bin/sh", "-c", "echo never"}, {}, QUICK);
  for (const int fd : held) close(fd);
  CHECK(setrlimit(RLIMIT_NOFILE, &saved) == 0);
  CHECK(r.failure.rfind("pipe failed: ", 0) == 0);
  CHECK_EQ(r.output, std::string());
}
#endif

TEST("runCommand: a program that cannot start is a failure, not a crash") {
  const support::TempDir dir;
  const RunResult r = gnomus::runCommand({(dir.path() / "absent").string()}, {}, QUICK);
  CHECK(r.failure.rfind("could not start absent: ", 0) == 0);
  CHECK_EQ(r.output, std::string());
}

TEST("runCommand: the child is killed at the timeout and its output is discarded") {
  const auto started = std::chrono::steady_clock::now();
  const RunResult r = runChild({"move-and-hang"}, QUICK);
  CHECK(std::chrono::steady_clock::now() - started < std::chrono::seconds(30));
  CHECK_EQ(r.failure, std::string("timed out"));
  CHECK_EQ(r.output, std::string());
}

// A runaway CLI must not exhaust memory before the timeout.
TEST("runCommand: output beyond the limit fails the run at once and keeps nothing") {
  const RunLimits small{std::chrono::seconds(30), milliseconds(200), 1000};
  const auto started = std::chrono::steady_clock::now();
  const RunResult r = runChild({"flood-and-hang", "1001"}, small);
  CHECK(std::chrono::steady_clock::now() - started < std::chrono::seconds(20));
  CHECK_EQ(r.output, std::string());
  CHECK_EQ(r.failure, std::string("output over 1 MiB"));
}

TEST("runCommand: exactly the limit is kept") {
  const RunLimits small{std::chrono::seconds(30), milliseconds(200), 1000};
  const RunResult r = runChild({"flood", "1000"}, small);
  CHECK_EQ(r.output, std::string(1000, 'x'));
  CHECK_EQ(r.failure, std::string());
}

// A grandchild that inherits the pipes must not hold the game until the timeout. The child answers only once its
// grandchild has written the marker, and says "no grandchild" on stderr when it could not start one.
TEST("runCommand: after the child exits, a grandchild holding the pipes gets only the grace period") {
  const support::TempDir dir;
  const std::string marker = dir.file("grandchild");
  const RunLimits patient{std::chrono::seconds(60), milliseconds(300), gnomus::MEBIBYTE};
  const auto started = std::chrono::steady_clock::now();
  const RunResult r = runChild({"orphan", marker}, patient);
  CHECK(std::chrono::steady_clock::now() - started < std::chrono::seconds(30));
  CHECK(std::filesystem::exists(gnomus::pathFromUtf8(marker)));
  CHECK_EQ(r.output, std::string("parent done\n"));
  CHECK_EQ(r.failure, std::string());
}

// The deadline is for an agent that does not answer: once it has exited, only the grace period applies. The
// grandchild starts after the child and lingers for the whole deadline, so it always holds the pipes past it;
// the only timing this assumes is that the child starts and exits within the deadline.
TEST("runCommand: once the agent exits, a grandchild holding the pipes past the deadline does not cost the answer") {
  constexpr milliseconds deadline{5000};
  const support::TempDir dir;
  const std::string marker = dir.file("grandchild");
  const RunLimits limits{deadline, std::chrono::seconds(30), gnomus::MEBIBYTE};
  const RunResult r = runChild({"late-orphan", marker, std::to_string(deadline.count())}, limits);
  CHECK(std::filesystem::exists(gnomus::pathFromUtf8(marker)));
  CHECK_EQ(r.failure, std::string());
  CHECK_EQ(r.output, std::string("late answer\n"));
}

// Each stream is decoded on its own (ports/SPEC.md): a character cannot start on stdout and end on stderr.
TEST("OutputSink: a character split between stdout and stderr is two replacement characters") {
  gnomus::OutputSink sink(gnomus::MEBIBYTE);
  sink.append(gnomus::OutputSink::STDOUT, "\xE4\xB8");
  sink.append(gnomus::OutputSink::STDERR, "\xAD");
  CHECK_EQ(sink.combined(), std::string("\xEF\xBF\xBD\xEF\xBF\xBD"));
}

TEST("runCommand: no usable temp folder is a failure before anything runs") {
  const support::TempDir dir;
  const std::string missing = (dir.path() / "missing" / "deeper").string();
  const support::ScopedEnv tmp("TMP", missing);
  const support::ScopedEnv temp("TEMP", missing);
  const support::ScopedEnv tmpdir("TMPDIR", missing);
  const RunResult r = runChild({"streams"});
  CHECK_EQ(r.failure, std::string("could not create a work folder for the agent"));
  CHECK_EQ(r.output, std::string());
}
