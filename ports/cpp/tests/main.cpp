// Unit test entry point. `unit_tests [FILTER]` runs every test whose name contains FILTER.
// The same binary also plays the child processes the tests spawn:
//   --child MODE ...      stdout/stderr/exit behaviours for the process tests (see childMain)
//   copied as `claude`    a fake agent CLI that answers with the first legal move in its prompt
#include <chrono>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

#include "check.hpp"
#include "cli.hpp"
#include "support.hpp"

namespace {

[[noreturn]] void hang() {
  for (;;) std::this_thread::sleep_for(std::chrono::hours(1));  // killed by the test that started it
}

// A child whose grandchild did not start exits with this, after saying so on stderr, so a test that needs the
// grandchild fails instead of passing without it.
constexpr int EXIT_NO_GRANDCHILD = 3;
// How long a child waits for its grandchild's marker file before it gives up.
constexpr auto GRANDCHILD_START_LIMIT = std::chrono::seconds(20);
constexpr auto MARKER_POLL = std::chrono::milliseconds(10);

// Starts this binary again as `--child MODE...`, inheriting stdout and stderr, and returns whether it started.
bool spawnGrandchild(const std::vector<std::string> &mode) {
  std::vector<std::string> argv{support::selfExe(), "--child"};
  argv.insert(argv.end(), mode.begin(), mode.end());
#ifdef _WIN32
  std::wstring wideCommandLine = gnomus::detail::widen(gnomus::quoteWinCommandLine(argv));
  STARTUPINFOW startup{};
  startup.cb = sizeof startup;
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  PROCESS_INFORMATION started{};
  const BOOL created =
      CreateProcessW(nullptr, wideCommandLine.data(), nullptr, nullptr, TRUE, 0, nullptr, nullptr, &startup, &started);
  if (!created) return false;
  CloseHandle(started.hThread);
  CloseHandle(started.hProcess);
  return true;
#else
  std::vector<char *> raw;
  raw.reserve(argv.size() + 1);
  for (std::string &arg : argv) raw.push_back(arg.data());
  raw.push_back(nullptr);
  const pid_t pid = fork();
  if (pid == 0) {
    execv(raw[0], raw.data());
    _exit(EXIT_NO_GRANDCHILD);
  }
  return pid > 0;
#endif
}

// Starts a grandchild that writes `marker` once it runs and waits for that file, so the caller knows a process
// holding the pipes exists before it exits.
bool startGrandchild(const std::vector<std::string> &mode, const std::string &marker) {
  if (!spawnGrandchild(mode)) return false;
  const auto giveUp = std::chrono::steady_clock::now() + GRANDCHILD_START_LIMIT;
  while (!std::filesystem::exists(gnomus::pathFromUtf8(marker))) {
    if (std::chrono::steady_clock::now() >= giveUp) return false;
    std::this_thread::sleep_for(MARKER_POLL);
  }
  return true;
}

void writeMarker(const std::string &marker) { std::ofstream(gnomus::pathFromUtf8(marker)) << "started\n"; }

void say(const std::string &text) { std::cout << text << std::flush; }

// `orphan MARKER` leaves a grandchild that never exits; `late-orphan MARKER MS` one that exits after MS
// milliseconds. Either way this child answers and exits only once the grandchild is running.
int orphan(const std::vector<std::string> &args) {
  const bool late = args.at(1) == "late-orphan";
  const std::string &marker = args.at(2);
  std::vector<std::string> grandchild{late ? "mark-and-linger" : "mark-and-hang", marker};
  if (late) grandchild.push_back(args.at(3));
  if (!startGrandchild(grandchild, marker)) {
    std::cerr << "no grandchild\n" << std::flush;
    return EXIT_NO_GRANDCHILD;
  }
  say(late ? "late answer\n" : "parent done\n");
  return 0;
}

// Where the child runs, how many entries that folder holds, and its CLAUDECODE.
void probe() {
  std::error_code error;
  const std::filesystem::path cwd = std::filesystem::current_path(error);
  std::size_t entries = 0;
  for (std::filesystem::directory_iterator it(cwd, error), end; !error && it != end; it.increment(error)) entries++;
  say(cwd.string() + "\n" + std::to_string(entries) + "\n[" + gnomus::processEnv("CLAUDECODE").value_or("") + "]\n");
}

// The arguments as the program received them, each one after the mode as hex bytes.
void printArguments(const std::vector<std::string> &args) {
  std::ostringstream line;
  line << args.at(0) << ' ' << args.at(1) << std::hex << std::setfill('0');
  for (std::size_t i = 2; i < args.size(); i++) {
    line << ' ';
    for (const char ch : args[i]) line << std::setw(2) << static_cast<int>(static_cast<unsigned char>(ch));
  }
  say(line.str() + "\n");
}

int childMain(const std::vector<std::string> &args) {
#ifdef _WIN32
  _setmode(_fileno(stdout), _O_BINARY);  // the tests compare bytes, not Windows text-mode line endings
  _setmode(_fileno(stderr), _O_BINARY);
#endif
  const std::string &mode = args.at(1);
  if (mode == "streams") {  // stderr first, so only the reader can put stdout ahead
    std::cerr << "to stderr\n" << std::flush;
    say("to stdout\n");
  } else if (mode == "probe") {
    probe();
  } else if (mode == "env") {
    say("[" + gnomus::processEnv(args.at(2)).value_or("") + "]\n");
  } else if (mode == "arguments") {
    printArguments(args);
  } else if (mode == "move-and-exit") {
    say("MOVE: e4\n");
    return std::stoi(args.at(2));
  } else if (mode == "flood") {
    say(std::string(std::stoul(args.at(2)), 'x'));
  } else if (mode == "flood-and-hang") {
    say(std::string(std::stoul(args.at(2)), 'x'));
    hang();
  } else if (mode == "move-and-hang") {
    say("MOVE: e4\n");
    hang();
  } else if (mode == "orphan" || mode == "late-orphan") {  // MARKER [MS]: exits, leaving a grandchild on the pipes
    return orphan(args);
  } else if (mode == "mark-and-hang") {  // MARKER
    writeMarker(args.at(2));
    hang();
  } else if (mode == "mark-and-linger") {  // MARKER MS: holds the pipes for MS milliseconds, then exits
    writeMarker(args.at(2));
    std::this_thread::sleep_for(std::chrono::milliseconds(std::stoi(args.at(3))));
  } else if (mode == "hang") {
    hang();
  } else {
    std::cerr << "unknown child mode " << mode << "\n";
    return 2;
  }
  return 0;
}

// A fake agent CLI: answers with the first move after "Legal moves: " in the prompt argument.
int fakeAgent(const std::vector<std::string> &args) {
  for (const std::string &arg : args) {
    const std::size_t at = arg.find("Legal moves: ");
    if (at == std::string::npos) continue;
    const std::size_t start = at + std::string("Legal moves: ").size();
    std::cout << "MOVE: " << arg.substr(start, arg.find_first_of(",\n", start) - start) << "\n" << std::flush;
    return 0;
  }
  return 1;
}

std::string locateSelf(const char *argv0) {
#ifdef _WIN32
  static_cast<void>(argv0);
  std::wstring wide(MAX_PATH, L'\0');
  const DWORD size = GetModuleFileNameW(nullptr, wide.data(), static_cast<DWORD>(wide.size()));
  wide.resize(size);
  const int bytes = WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(size), nullptr, 0, nullptr, nullptr);
  std::string narrow(static_cast<std::size_t>(bytes), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide.data(), static_cast<int>(size), narrow.data(), bytes, nullptr, nullptr);
  return narrow;
#else
  return std::filesystem::absolute(argv0).string();
#endif
}

int dispatch(const std::vector<std::string> &args) {
  if (std::filesystem::path(support::selfExe()).stem() == "claude") return fakeAgent(args);
  if (!args.empty() && args[0] == "--child") return childMain(args);
  return check::run(args.empty() ? "" : args[0]);
}

}  // namespace

// The handler writes to std::cerr, which the linter cannot prove never throws.
int main(int argc, char **argv) {  // NOLINT(bugprone-exception-escape)
  try {
    support::selfExe() = locateSelf(argv[0]);
    return dispatch(gnomus::programArguments(argc, argv));
  } catch (const std::exception &error) {
    std::cerr << "unit_tests: " << error.what() << "\n";
    return 1;
  }
}
