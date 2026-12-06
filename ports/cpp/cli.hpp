// The command line of ports/SPEC.md. Exit codes: 0 done, 1 an internal error or output that could not be written,
// 2 usage error or refused input.
#pragma once

#include <exception>
#include <functional>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "agents.hpp"
#include "chess.hpp"
#include "engine.hpp"
#include "game.hpp"

#ifdef _WIN32
#include <shellapi.h>  // CommandLineToArgvW; windows.h comes first, through process.hpp
#ifdef _MSC_VER
#pragma comment(lib, "shell32.lib")
#endif
#endif

namespace gnomus {

inline constexpr int EXIT_FAILED = 1;
// ports/SPEC.md: no search this deep can finish, and the cap keeps the recursion far inside the stack.
inline constexpr int MAX_SEARCH_DEPTH = 99;

inline constexpr std::string_view USAGE =
    "usage: gnomuschess [--opponent engine|auto|claude|codex|gemini] [--color w|b] [--depth 1-5]\n"
    "       gnomuschess --about | --agents | --perft DEPTH [FEN] | --bestmove DEPTH FEN\n";

namespace detail {

[[nodiscard]] inline int usageError(Console io) {
  io.err << USAGE;
  return EXIT_USAGE;
}

// `--perft DEPTH [FEN]` and `--bestmove DEPTH FEN`, the FEN being every remaining argument joined with spaces;
// a FEN of nothing but spaces is no FEN. `rest` is everything after the command.
[[nodiscard]] inline int analyse(bool perftCommand, const std::vector<std::string> &rest, Console io) {
  const std::optional<int> depth = rest.empty() ? std::nullopt : parsePositive(rest[0]);
  const std::string fen = rest.empty() ? std::string() : joined({rest.begin() + 1, rest.end()}, " ");
  const bool blank = fen.find_first_not_of(' ') == std::string::npos;
  if (!depth || *depth > MAX_SEARCH_DEPTH || (blank && !perftCommand)) return usageError(io);
  if (!blank && !validFen(fen)) {
    io.err << "gnomuschess: bad FEN\n";
    return EXIT_USAGE;
  }
  Chess c(blank ? std::string(START_FEN) : fen);
  if (perftCommand) {
    io.out << perft(c, *depth) << "\n";
    return 0;
  }
  const std::optional<Move> best = bestMove(c, *depth, randomTiePicker());
  io.out << (best ? uci(*best) : "(none)") << "\n";
  return 0;
}

// The exit code of a flag that does its whole job at once (--about, --perft ...), or nothing for a game option.
[[nodiscard]] inline std::optional<int> runAction(const std::vector<std::string> &args, std::size_t at, Console io,
                                                  const EnvLookup &env) {
  const std::string &flag = args[at];
  if (flag == "--help" || flag == "-h") {
    io.out << USAGE;
    return 0;
  }
  if (flag == "--about") {
    io.out << ABOUT << "\n";
    return 0;
  }
  if (flag == "--agents") {
    printAgents(detectAgents(env), io.out);
    return 0;
  }
  if (flag != "--perft" && flag != "--bestmove") return std::nullopt;
  const std::vector<std::string> rest(args.begin() + static_cast<std::ptrdiff_t>(at) + 1, args.end());
  return analyse(flag == "--perft", rest, io);
}

// Applies `--opponent ID`, `--color w|b` or `--depth 1-5`; false for any other flag or a bad value.
[[nodiscard]] inline bool applyOption(const std::string &flag, const std::string &value, GameOptions &options) {
  if (flag == "--opponent") {
    options.opponent = value;
    return true;
  }
  if (flag == "--color") {
    if (value != "w" && value != "b") return false;
    options.human = value[0];
    return true;
  }
  const std::optional<int> depth = parsePositive(value);
  if (flag != "--depth" || !depth || *depth > MAX_DEPTH) return false;
  options.depth = *depth;
  return true;
}

}  // namespace detail

// Runs the program for `args` (argv without the program name).
[[nodiscard]] inline int runCli(const std::vector<std::string> &args, Console io, const EnvLookup &env) {
  GameOptions options;
  for (std::size_t i = 0; i < args.size(); i += 2) {
    if (const std::optional<int> exitCode = detail::runAction(args, i, io, env)) return *exitCode;
    if (i + 1 >= args.size() || !detail::applyOption(args[i], args[i + 1], options)) return detail::usageError(io);
  }
  const AgentRunner run = [&](const Detected &agent, const std::vector<std::string> &agentArgs) {
    return runAgent(agent, agentArgs, env);
  };
  return playGame(options, Players{detectAgents(env), run, randomTiePicker()}, io);
}

// The arguments after the program name, as UTF-8. On Windows the C runtime converts the narrow argv to the ANSI
// code page with best-fit mapping, which turns characters SPEC refuses (a full-width digit, an em space) into
// ones it accepts, so they are read from the wide command line instead.
[[nodiscard]] inline std::vector<std::string> programArguments(int argc, char **argv) {
#ifdef _WIN32
  static_cast<void>(argc);
  static_cast<void>(argv);
  int count = 0;
  const std::unique_ptr<LPWSTR, decltype(&LocalFree)> wide(CommandLineToArgvW(GetCommandLineW(), &count), &LocalFree);
  if (!wide) throw std::runtime_error("cannot read the command line");
  std::vector<std::string> args;
  for (int i = 1; i < count; i++) args.push_back(detail::narrow(wide.get()[i]));
  return args;
#else
  return {argv + 1, argv + argc};
#endif
}

// Reads the arguments after the program name. runProgram calls it inside its boundary, so a command line that
// cannot be read is reported like any other failure.
using ArgumentReader = std::function<std::vector<std::string>()>;

namespace detail {

// The last report runProgram makes. A stream that throws on a failed write (std::ios_base::exceptions) has failed
// at the one place left to report to, so the exit status alone carries the failure.
inline void reportFailure(std::ostream &err, const char *what) noexcept {
  try {
    err << "gnomuschess: " << what << "\n";
  } catch (const std::ios_base::failure &) {
    return;
  }
}

}  // namespace detail

// The program boundary: whatever escapes reading the arguments or runCli (an allocation failure, a broken
// environment) and output that could not be written (a closed pipe, a full disk) are reported on stderr as one
// line, never as a crash or a silent success.
[[nodiscard]] inline int runProgram(const ArgumentReader &readArguments, Console io, const EnvLookup &env) {
  try {
    const int code = runCli(readArguments(), io, env);
    if (io.out.flush()) return code;
    io.err << "gnomuschess: could not write the output\n";
  } catch (const std::exception &error) {
    detail::reportFailure(io.err, error.what());
  }
  return EXIT_FAILED;
}

}  // namespace gnomus
