// The command line: every flag and every usage error, through runCli with captured streams.
#include <filesystem>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "check.hpp"
#include "cli.hpp"
#include "support.hpp"

namespace {

struct CliRun {
  int code;
  std::string out;
  std::string err;
};

CliRun cli(const std::vector<std::string> &args, const std::string &input = "",
           const gnomus::EnvLookup &env = support::fakeEnv({})) {
  std::istringstream in(input);
  std::ostringstream out;
  std::ostringstream err;
  const int code = gnomus::runCli(args, gnomus::Console{in, out, err}, env);
  return {code, out.str(), err.str()};
}

std::string usage() { return std::string(gnomus::USAGE); }

// An argument reader for runProgram that hands over `args` as if read from the command line.
gnomus::ArgumentReader given(std::vector<std::string> args) {
  return [args = std::move(args)] { return args; };
}

// A usage error keeps stdout clean for a caller piping the output: the usage goes to stderr.
void checkUsageError(const CliRun &run) {
  CHECK_EQ(run.code, 2);
  CHECK_EQ(run.out, std::string());
  CHECK_EQ(run.err, usage());
}

constexpr const char *BACK_RANK_MATE = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";

}  // namespace

TEST("cli: --about prints the SPEC text") {
  const CliRun run = cli({"--about"});
  CHECK_EQ(run.code, 0);
  CHECK_EQ(run.out, std::string("gnomus chess - https://github.com/agentic-work/gnomuschess\n"
                                "  https://gnomus.ai - What do you want to make?\n"));
}

TEST("cli: --help and -h print usage and succeed") {
  for (const char *flag : {"--help", "-h"}) {
    const CliRun run = cli({flag});
    CHECK_EQ(run.code, 0);
    CHECK_EQ(run.out, usage());
  }
}

TEST("cli: --perft prints only the node count, from the start or from a FEN") {
  CHECK_EQ(cli({"--perft", "3"}).out, std::string("8902\n"));
  CHECK_EQ(cli({"--perft", "2", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1"}).out, std::string("191\n"));
}

TEST("cli: --perft and --bestmove accept a FEN split over several arguments") {
  CHECK_EQ(cli({"--perft", "2", "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8", "w", "-", "-", "0", "1"}).out, std::string("191\n"));
  CHECK_EQ(cli({"--bestmove", "1", "6k1/5ppp/8/8/8/8/5PPP/R5K1", "w", "-", "-", "0", "1"}).out, std::string("a1a8\n"));
}

TEST("cli: an argument after the FEN is part of it, so the FEN is bad") {
  for (const char *command : {"--perft", "--bestmove"}) {
    const CliRun run = cli({command, "1", BACK_RANK_MATE, "extra"});
    CHECK_EQ(run.code, 2);
    CHECK_EQ(run.err, std::string("gnomuschess: bad FEN\n"));
  }
}

// Read as a number prefix, "2x" would quietly run at depth 2.
TEST("cli: a DEPTH that is not a whole number of at least 1 is a usage error") {
  for (const char *depth : {"2x", "0", "-1", "+2", "", "x", " 2", "2.0", "100", "99999999999999999999"}) {
    for (const char *command : {"--perft", "--bestmove"}) {
      checkUsageError(cli({command, depth, BACK_RANK_MATE}));
    }
  }
  checkUsageError(cli({"--perft"}));
  checkUsageError(cli({"--bestmove", "2"}));
}

TEST("cli: the largest DEPTH is 99") {
  CHECK_EQ(cli({"--perft", "99", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"}).out, std::string("0\n"));
}

TEST("cli: a blank FEN is the start position for --perft and missing for --bestmove") {
  for (const char *blank : {"", "  "}) {
    CHECK_EQ(cli({"--perft", "1", blank}).out, std::string("20\n"));
    checkUsageError(cli({"--bestmove", "1", blank}));
  }
}

TEST("cli: an option after DEPTH is part of the FEN") {
  for (const char *option : {"--about", "--depth"}) {
    const CliRun run = cli({"--perft", "1", option, "2"});
    CHECK_EQ(run.code, 2);
    CHECK_EQ(run.err, std::string("gnomuschess: bad FEN\n"));
  }
}

TEST("cli: option values are checked as they are read, even before a command") {
  for (const std::vector<std::string> &args : std::vector<std::vector<std::string>>{
           {"--color", "x", "--about"}, {"--color", "W", "--perft", "1"}, {"--depth", "9", "--about"}, {"--perft=2"}}) {
    checkUsageError(cli(args));
  }
}

TEST("cli: reading stops at the first command") {
  CHECK_EQ(cli({"--about", "--color", "x"}).code, 0);
}

TEST("cli: a bad FEN is reported on stderr with exit 2") {
  for (const char *command : {"--perft", "--bestmove"}) {
    const CliRun run = cli({command, "1", "not a fen"});
    CHECK_EQ(run.code, 2);
    CHECK_EQ(run.err, std::string("gnomuschess: bad FEN\n"));
    CHECK_EQ(run.out, std::string());
  }
}

TEST("cli: --bestmove prints the engine's move in UCI") {
  for (const char *depth : {"1", "2", "3"})
    CHECK_EQ(cli({"--bestmove", depth, BACK_RANK_MATE}).out, std::string("a1a8\n"));
}

TEST("cli: --bestmove with no legal move prints (none) and succeeds") {
  const CliRun run = cli({"--bestmove", "2", "7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"});
  CHECK_EQ(run.code, 0);
  CHECK_EQ(run.out, std::string("(none)\n"));
}

TEST("cli: --depth must be 1 to 5 and --color must be w or b") {
  for (const std::vector<std::string> &args : std::vector<std::vector<std::string>>{
           {"--depth", "0"}, {"--depth", "6"}, {"--depth", "x"}, {"--color", "white"}, {"--color", ""}}) {
    std::vector<std::string> full{"--opponent", "engine"};
    full.insert(full.end(), args.begin(), args.end());
    checkUsageError(cli(full, "quit\n"));
  }
}

TEST("cli: unknown flags and flags missing their value are usage errors") {
  const std::vector<std::vector<std::string>> refused = {
    {"--bogus"}, {"--bogus", "1"}, {"--opponent"}, {"--color"}, {"--depth"}, {"stray"}, {"stray", "x"},
  };
  for (const std::vector<std::string> &args : refused) {
    checkUsageError(cli(args));
  }
}

TEST("cli: options apply to the game: colour, depth and opponent") {
  const CliRun run = cli({"--opponent", "engine", "--color", "b", "--depth", "1"}, "quit\n");
  CHECK_EQ(run.code, 0);
  CHECK(run.out.find("you play Black against Gnomus engine.") != std::string::npos);
  CHECK(run.out.find("Gnomus engine plays ") != std::string::npos);
  CHECK(cli({"--opponent", "engine", "--color", "w"}, "quit\n").out.find("you play White") != std::string::npos);
  CHECK_EQ(cli({"--opponent", "nobody"}).err, std::string("unknown opponent: 'nobody'\n"));
}

TEST("cli: --color alone sets the colour and the game asks only for the opponent") {
  const CliRun run = cli({"--color", "b", "--depth", "1"}, "\nquit\n");
  CHECK_EQ(run.code, 0);
  CHECK(run.out.find("Play as") == std::string::npos);
  CHECK(run.out.find("you play Black against Gnomus engine.") != std::string::npos);
}

TEST("cli: an empty --opponent is refused, not asked about") {
  const CliRun run = cli({"--opponent", ""}, "\nquit\n");
  CHECK_EQ(run.code, 2);
  CHECK_EQ(run.err, std::string("unknown opponent: ''\n"));
  CHECK(run.out.find("Opponent:") == std::string::npos);
}

TEST("cli: a zero-padded DEPTH is read by its value") {
  CHECK_EQ(cli({"--perft", "00000000000000000000000000002"}).out, std::string("400\n"));
}

TEST("cli: with no --opponent the game asks for colour and opponent") {
  const CliRun run = cli({}, "w\n1\nquit\n");
  CHECK_EQ(run.code, 0);
  CHECK(run.out.rfind("Play as (w)hite or (b)lack? [w] ", 0) == 0);
}

TEST("cli: --agents lists what the environment provides") {
  const support::TempDir bin;
  bin.write("gemini" + gnomus::agentSuffixes()[0], "", true);
  const CliRun run = cli({"--agents"}, "", support::fakeEnv({{"PATH", bin.path().string()}, {"GEMINI_API_KEY", "k"}}));
  CHECK_EQ(run.code, 0);
  const std::string gemini = (bin.path() / ("gemini" + gnomus::agentSuffixes()[0])).string();
  CHECK_EQ(run.out, "claude missing -\ncodex missing -\ngemini ready " + gemini + "\n");
}

TEST("cli: a whole game against a real agent process, end to end") {
  const support::TempDir bin;
  const std::filesystem::path fake = bin.path() / ("claude" + gnomus::agentSuffixes()[0]);
  std::filesystem::copy_file(support::selfExe(), fake);
  std::filesystem::permissions(fake, std::filesystem::perms::owner_exec, std::filesystem::perm_options::add);
  const gnomus::EnvLookup env = support::fakeEnv({{"PATH", bin.path().string()}, {"ANTHROPIC_API_KEY", "k"}});
  const CliRun run = cli({"--opponent", "auto"}, "e4\nquit\n", env);
  CHECK_EQ(run.code, 0);
  CHECK(run.out.find("you play White against Claude Code.") != std::string::npos);
  CHECK(run.out.find("Claude Code plays a6\n") != std::string::npos);
}

// A stream whose every write fails, like a stdout whose reader has gone away.
class ClosedStream : public std::ostream {
 public:
  ClosedStream() : std::ostream(nullptr) {}
};

TEST("program: output that cannot be written is one line on stderr and exit 1") {
  std::istringstream in;
  ClosedStream out;
  std::ostringstream err;
  CHECK_EQ(gnomus::runProgram(given({"--perft", "1"}), gnomus::Console{in, out, err}, support::fakeEnv({})), 1);
  CHECK_EQ(err.str(), std::string("gnomuschess: could not write the output\n"));
}

TEST("program: a game stops at the first output that cannot be written") {
  std::istringstream in("e4\ne5\nNf3\n");
  ClosedStream out;
  std::ostringstream err;
  CHECK_EQ(gnomus::runProgram(given({"--opponent", "engine"}), gnomus::Console{in, out, err}, support::fakeEnv({})), 1);
  CHECK_EQ(in.tellg(), std::streampos(0));
}

TEST("program: the arguments arrive as UTF-8, so characters SPEC refuses are not mapped to ones it accepts") {
  const std::string fullWidthTwo = "\xef\xbc\x92";
  const std::string emSpace = "\xe2\x80\x83";
  const gnomus::RunResult r =
      gnomus::runCommand({support::selfExe(), "--child", "arguments", fullWidthTwo, emSpace}, {}, gnomus::AGENT_LIMITS);
  CHECK_EQ(r.output, std::string("--child arguments efbc92 e28083\n"));
}

TEST("program: an exception escaping the command line becomes one line on stderr and exit 1") {
  const gnomus::EnvLookup broken = [](const std::string &) -> std::optional<std::string> {
    throw std::runtime_error("environment unavailable");
  };
  std::istringstream in;
  std::ostringstream out;
  std::ostringstream err;
  CHECK_EQ(gnomus::runProgram(given({"--agents"}), gnomus::Console{in, out, err}, broken), 1);
  CHECK_EQ(err.str(), std::string("gnomuschess: environment unavailable\n"));
  CHECK_EQ(gnomus::runProgram(given({"--about"}), gnomus::Console{in, out, err}, broken), 0);
}

TEST("program: arguments that cannot be read are one line on stderr and exit 1, not a crash") {
  const gnomus::ArgumentReader unreadable = []() -> std::vector<std::string> {
    throw std::runtime_error("cannot read the command line");
  };
  std::istringstream in;
  std::ostringstream out;
  std::ostringstream err;
  CHECK_EQ(gnomus::runProgram(unreadable, gnomus::Console{in, out, err}, support::fakeEnv({})), 1);
  CHECK_EQ(out.str(), std::string());
  CHECK_EQ(err.str(), std::string("gnomuschess: cannot read the command line\n"));
}

// A stream buffer that refuses every byte, like a stderr whose reader has gone away.
struct RefusingBuffer : std::streambuf {
  int_type overflow(int_type) override { return traits_type::eof(); }
};

TEST("program: a stderr that throws on a failed write leaves the exit status to report the failure") {
  const gnomus::EnvLookup broken = [](const std::string &) -> std::optional<std::string> {
    throw std::runtime_error("environment unavailable");
  };
  std::istringstream in;
  std::ostringstream out;
  RefusingBuffer refusing;
  std::ostream err(&refusing);
  err.exceptions(std::ios_base::badbit);
  CHECK_EQ(gnomus::runProgram(given({"--agents"}), gnomus::Console{in, out, err}, broken), 1);
  CHECK(err.bad());
}
