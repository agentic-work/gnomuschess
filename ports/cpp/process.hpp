// Runs one agent CLI as an untrusted child process: argv only (never a shell), stdin from the null device, a
// fresh empty working folder, chosen environment variables removed, bounded time and output, and the whole
// process tree killed at the end (a job object on Windows, a process group on POSIX).
#pragma once

#include <algorithm>
#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <optional>
#include <random>
#include <string>
#include <string_view>
#include <system_error>
#include <vector>

#include "utf8.hpp"

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX  // windows.h must not define min/max macros: they break std::min / std::max
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

#include <cwchar>
#else
#include <cerrno>
#include <cstring>
#ifdef GNOMUS_GCOV_DUMP
extern "C" void __gcov_dump(void);  // libgcov, linked by --coverage
#endif

#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>
#endif

namespace gnomus {

struct RunLimits {
  std::chrono::milliseconds timeout;
  std::chrono::milliseconds pipeGrace;  // how long a grandchild may hold the pipes after the child exits
  std::size_t outputBytes;              // kept from each of stdout and stderr (ports/SPEC.md)
};

inline constexpr std::size_t MEBIBYTE = std::size_t{1024} * 1024;
inline constexpr RunLimits AGENT_LIMITS{std::chrono::seconds(120), std::chrono::seconds(2), MEBIBYTE};

struct RunResult {
  std::string output;   // stdout followed by stderr, never interleaved, as UTF-8
  std::string failure;  // why the run failed (ports/SPEC.md); empty when the command exited, whatever its status
};

// The last component of a path, for messages that must fit the fallback snippet.
[[nodiscard]] inline std::string fileName(const std::string &path) {
  const std::size_t slash = path.find_last_of("/\\");
  return slash == std::string::npos ? path : path.substr(slash + 1);
}

// One argument quoted per the MSVC CommandLineToArgvW rules: always wrapped in quotes, embedded quotes
// escaped, backslashes doubled only before a quote (including the closing one). Newlines pass through.
[[nodiscard]] inline std::string quoteWinArg(std::string_view arg) {
  std::string quoted = "\"";
  std::size_t slashes = 0;
  for (const char ch : arg) {
    if (ch == '\\') {
      slashes++;
      continue;
    }
    quoted.append(ch == '"' ? slashes * 2 + 1 : slashes, '\\');
    slashes = 0;
    quoted += ch;
  }
  quoted.append(slashes * 2, '\\');
  return quoted + "\"";
}

// The command line CreateProcessW takes for argv: each argument quoted by quoteWinArg, separated by spaces.
[[nodiscard]] inline std::string quoteWinCommandLine(const std::vector<std::string> &argv) {
  std::string commandLine;
  for (const std::string &arg : argv) commandLine += (commandLine.empty() ? "" : " ") + quoteWinArg(arg);
  return commandLine;
}

// Collects stdout and stderr separately, each up to the byte limit. Each is decoded on its own (ports/SPEC.md), so a
// character cannot begin on stdout and end on stderr.
class OutputSink {
 public:
  static constexpr std::size_t STDOUT = 0;
  static constexpr std::size_t STDERR = 1;

  explicit OutputSink(std::size_t limit) : limit_(limit) {}

  void append(std::size_t stream, std::string_view bytes) {
    std::string &kept = streams_.at(stream);
    const std::size_t room = limit_ - std::min(limit_, kept.size());
    kept.append(bytes.substr(0, room));
    overflowed_ = overflowed_ || bytes.size() > room;
  }

  [[nodiscard]] bool overflowed() const { return overflowed_; }
  [[nodiscard]] std::string combined() const { return validUtf8(streams_[STDOUT]) + validUtf8(streams_[STDERR]); }

 private:
  std::size_t limit_;
  std::array<std::string, 2> streams_;
  bool overflowed_ = false;
};

namespace detail {

inline constexpr std::size_t READ_CHUNK_BYTES = 4096;
inline constexpr int POLL_INTERVAL_MS = 20;
inline constexpr int RUN_DIR_ATTEMPTS = 16;
inline constexpr int EXIT_CANNOT_CHDIR = 126;
inline constexpr int EXIT_CANNOT_EXEC = 127;

using Clock = std::chrono::steady_clock;

// A fresh empty folder for one run, so the CLI does not start in the user's project; removed afterwards.
class RunDir {
 public:
  RunDir() {
    std::error_code error;
    const std::filesystem::path base = std::filesystem::temp_directory_path(error);
    std::random_device entropy;
    for (int attempt = 0; attempt < RUN_DIR_ATTEMPTS && path_.empty() && !error; attempt++) {
      const std::string name = "gnomus-agent-" + std::to_string(entropy()) + std::to_string(entropy());
      std::filesystem::path candidate = base / name;
      if (std::filesystem::create_directory(candidate, error)) path_ = std::move(candidate);
    }
  }
  // remove_all with an error_code throws only bad_alloc, and terminating then is the right outcome.
  ~RunDir() {  // NOLINT(bugprone-exception-escape)
    std::error_code ignored;  // a leftover empty temp folder is not worth failing the game over
    if (!path_.empty()) std::filesystem::remove_all(path_, ignored);
  }
  RunDir(const RunDir &) = delete;
  RunDir &operator=(const RunDir &) = delete;
  RunDir(RunDir &&) = delete;
  RunDir &operator=(RunDir &&) = delete;

  [[nodiscard]] const std::filesystem::path &path() const { return path_; }

 private:
  std::filesystem::path path_;
};

// Why a run that started failed (ports/SPEC.md), or "" when the command exited.
[[nodiscard]] inline std::string_view describeEnd(const OutputSink &sink, bool timedOut) {
  if (sink.overflowed()) return "output over 1 MiB";
  return timedOut ? "timed out" : "";
}

#ifdef _WIN32

class UniqueHandle {
 public:
  UniqueHandle() = default;
  ~UniqueHandle() { reset(); }
  UniqueHandle(const UniqueHandle &) = delete;
  UniqueHandle &operator=(const UniqueHandle &) = delete;
  UniqueHandle(UniqueHandle &&) = delete;
  UniqueHandle &operator=(UniqueHandle &&) = delete;

  void reset(HANDLE handle = nullptr) {
    if (handle_) CloseHandle(handle_);
    handle_ = handle == INVALID_HANDLE_VALUE ? nullptr : handle;
  }
  [[nodiscard]] HANDLE get() const { return handle_; }
  explicit operator bool() const { return handle_ != nullptr; }

 private:
  HANDLE handle_ = nullptr;
};

[[nodiscard]] inline RunResult windowsFailure(std::string_view what) {
  return {"", std::string(what) + " failed: error " + std::to_string(GetLastError())};
}

[[nodiscard]] inline std::wstring widen(const std::string &text) {
  const int size = static_cast<int>(text.size());
  const int wide = MultiByteToWideChar(CP_UTF8, 0, text.data(), size, nullptr, 0);
  std::wstring out(static_cast<std::size_t>(std::max(wide, 0)), L'\0');
  if (wide > 0) MultiByteToWideChar(CP_UTF8, 0, text.data(), size, out.data(), wide);
  return out;
}

[[nodiscard]] inline std::string narrow(const std::wstring &text) {
  const int size = static_cast<int>(text.size());
  const int bytes = WideCharToMultiByte(CP_UTF8, 0, text.data(), size, nullptr, 0, nullptr, nullptr);
  std::string out(static_cast<std::size_t>(std::max(bytes, 0)), '\0');
  if (bytes > 0) WideCharToMultiByte(CP_UTF8, 0, text.data(), size, out.data(), bytes, nullptr, nullptr);
  return out;
}

// The parent's environment block minus `unset`, or nothing when Windows cannot provide it.
[[nodiscard]] inline std::optional<std::wstring> environmentWithout(const std::vector<std::string> &unset) {
  const LPWCH block = GetEnvironmentStringsW();
  if (!block) return std::nullopt;
  std::wstring env;
  for (LPWCH entry = block; *entry; entry += std::wcslen(entry) + 1) {
    const bool drop = std::any_of(unset.begin(), unset.end(), [&](const std::string &name) {
      const std::wstring prefix = widen(name) + L"=";
      return _wcsnicmp(entry, prefix.c_str(), prefix.size()) == 0;
    });
    if (!drop) env.append(entry).push_back(L'\0');
  }
  FreeEnvironmentStringsW(block);
  return env;
}

struct Win32Child {
  UniqueHandle job;
  UniqueHandle process;
  std::array<UniqueHandle, 2> readers;  // stdout, stderr
};

// Starts argv suspended inside a kill-on-close job object, so the whole tree dies with the job.
[[nodiscard]] inline std::optional<RunResult> startWin32(const std::vector<std::string> &argv,
                                                         const std::filesystem::path &cwd,
                                                         const std::vector<std::string> &unset, Win32Child &child) {
  std::optional<std::wstring> env = environmentWithout(unset);
  if (!env) return windowsFailure("GetEnvironmentStringsW");
  SECURITY_ATTRIBUTES inheritable{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
  std::array<UniqueHandle, 2> writers;
  for (std::size_t i = 0; i < writers.size(); i++) {
    HANDLE read = nullptr;
    HANDLE write = nullptr;
    if (!CreatePipe(&read, &write, &inheritable, 0)) return windowsFailure("CreatePipe");
    child.readers.at(i).reset(read);
    writers.at(i).reset(write);
    if (!SetHandleInformation(read, HANDLE_FLAG_INHERIT, 0)) return windowsFailure("SetHandleInformation");
  }
  UniqueHandle nul;
  nul.reset(
      CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inheritable, OPEN_EXISTING, 0, nullptr));
  if (!nul) return windowsFailure("CreateFileW(NUL)");
  child.job.reset(CreateJobObjectW(nullptr, nullptr));
  if (!child.job) return windowsFailure("CreateJobObjectW");
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit{};
  limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  const BOOL limited =
      SetInformationJobObject(child.job.get(), JobObjectExtendedLimitInformation, &limit, sizeof limit);
  if (!limited) return windowsFailure("SetInformationJobObject");

  STARTUPINFOW startup{};
  startup.cb = sizeof startup;
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = nul.get();
  startup.hStdOutput = writers[0].get();
  startup.hStdError = writers[1].get();
  std::wstring wideCommandLine = widen(quoteWinCommandLine(argv));
  PROCESS_INFORMATION started{};
  // lpApplicationName is the resolved full path: Windows never searches the current folder for it.
  const BOOL created = CreateProcessW(widen(argv[0]).c_str(), wideCommandLine.data(), nullptr, nullptr, TRUE,
                                     CREATE_NO_WINDOW | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT, env->data(),
                                     cwd.wstring().c_str(), &startup, &started);
  if (!created) {
    return RunResult{"", "could not start " + fileName(argv[0]) + ": error " + std::to_string(GetLastError())};
  }
  child.process.reset(started.hProcess);
  UniqueHandle thread;
  thread.reset(started.hThread);
  // Outside the job the child is still suspended; runWin32 terminates it when this fails.
  if (!AssignProcessToJobObject(child.job.get(), started.hProcess)) return windowsFailure("AssignProcessToJobObject");
  if (ResumeThread(started.hThread) == static_cast<DWORD>(-1)) return windowsFailure("ResumeThread");
  return std::nullopt;
}

enum class PipeState : std::uint8_t { Data, Idle, Closed };

// Reads whatever is waiting on each open pipe without blocking; a broken pipe is closed.
[[nodiscard]] inline PipeState readAvailable(std::array<UniqueHandle, 2> &readers, OutputSink &sink) {
  std::array<char, READ_CHUNK_BYTES> buffer{};
  bool anyOpen = false;
  bool data = false;
  for (std::size_t stream = 0; stream < readers.size(); stream++) {
    UniqueHandle &reader = readers.at(stream);
    DWORD waiting = 0;
    if (!reader) continue;
    if (!PeekNamedPipe(reader.get(), nullptr, 0, nullptr, &waiting, nullptr)) {
      reader.reset();
      continue;
    }
    anyOpen = true;
    DWORD got = 0;  // ReadFile zeroes it before anything can fail
    if (waiting == 0) continue;
    const DWORD wanted = std::min<DWORD>(waiting, READ_CHUNK_BYTES);
    if (!ReadFile(reader.get(), buffer.data(), wanted, &got, nullptr)) reader.reset();
    sink.append(stream, std::string_view(buffer.data(), got));
    data = data || got > 0;
  }
  return data ? PipeState::Data : anyOpen ? PipeState::Idle : PipeState::Closed;
}

// Reads both pipes until they close, the output limit is hit, the grace period after the child's exit ends, or the
// deadline passes while the child still runs. Returns whether the deadline passed.
[[nodiscard]] inline bool drainWin32(Win32Child &child, const RunLimits &limits, OutputSink &sink) {
  const Clock::time_point deadline = Clock::now() + limits.timeout;
  std::optional<Clock::time_point> graceEnd;
  for (PipeState state = readAvailable(child.readers, sink); state != PipeState::Closed && !sink.overflowed();
       state = readAvailable(child.readers, sink)) {
    if (state == PipeState::Data) continue;
    const Clock::time_point now = Clock::now();
    if (!graceEnd && WaitForSingleObject(child.process.get(), 0) == WAIT_OBJECT_0) graceEnd = now + limits.pipeGrace;
    // Once the child has exited only the grace applies: the deadline is for a child that does not answer.
    if (now >= graceEnd.value_or(deadline)) return !graceEnd;
    if (graceEnd) Sleep(POLL_INTERVAL_MS);
    else WaitForSingleObject(child.process.get(), POLL_INTERVAL_MS);
  }
  return false;
}

[[nodiscard]] inline RunResult runWin32(const std::vector<std::string> &argv, const std::filesystem::path &cwd,
                                        const std::vector<std::string> &unset, const RunLimits &limits) {
  Win32Child child;
  if (std::optional<RunResult> failed = startWin32(argv, cwd, unset, child)) {
    if (child.process) TerminateProcess(child.process.get(), 1);  // created but never resumed
    return *failed;
  }
  OutputSink sink(limits.outputBytes);
  const bool timedOut = drainWin32(child, limits, sink);
  TerminateJobObject(child.job.get(), 1);  // whatever is left of the tree
  WaitForSingleObject(child.process.get(), INFINITE);
  const std::string failure(describeEnd(sink, timedOut));
  return {failure.empty() ? sink.combined() : "", failure};
}

#else

[[nodiscard]] inline RunResult posixFailure(const std::string &what) {
  return {"", what + " failed: " + std::strerror(errno)};
}

class UniqueFd {
 public:
  UniqueFd() = default;
  ~UniqueFd() { reset(); }
  UniqueFd(const UniqueFd &) = delete;
  UniqueFd &operator=(const UniqueFd &) = delete;
  UniqueFd(UniqueFd &&) = delete;
  UniqueFd &operator=(UniqueFd &&) = delete;

  void reset(int fd = -1) {
    if (fd_ >= 0) close(fd_);
    fd_ = fd;
  }
  [[nodiscard]] int get() const { return fd_; }

 private:
  int fd_ = -1;
};

struct PosixPipe {
  UniqueFd read;
  UniqueFd write;
};

[[nodiscard]] inline bool openPipe(PosixPipe &p) {
  std::array<int, 2> fds{};
  if (pipe(fds.data()) != 0) return false;
  p.read.reset(fds[0]);
  p.write.reset(fds[1]);
  return true;
}

// Coverage builds (make coverage) only: exec replaces the process before gcov's exit handler would write what the
// forked child ran, so the counters are written just before it.
inline void writeCoverageBeforeExec() {
#ifdef GNOMUS_GCOV_DUMP
  __gcov_dump();
#endif
}

// In the forked child: never returns. Destructors never run here, so the pipe ends are closed by hand.
[[noreturn]] inline void execChild(const std::vector<std::string> &argv, const std::filesystem::path &cwd,
                                   const std::vector<std::string> &unset, const std::array<PosixPipe, 2> &pipes) {
  setpgid(0, 0);  // own process group: the parent kills the agent's children with it
  if (chdir(cwd.c_str()) != 0) _exit(EXIT_CANNOT_CHDIR);
  for (const std::string &name : unset) unsetenv(name.c_str());
  const int devnull = open("/dev/null", O_RDONLY);
  if (devnull >= 0) dup2(devnull, STDIN_FILENO);
  if (devnull > STDIN_FILENO) close(devnull);
  dup2(pipes[0].write.get(), STDOUT_FILENO);
  dup2(pipes[1].write.get(), STDERR_FILENO);
  for (const PosixPipe &p : pipes) {
    close(p.read.get());
    close(p.write.get());
  }
  std::vector<char *> args;
  args.reserve(argv.size() + 1);
  for (const std::string &arg : argv) args.push_back(const_cast<char *>(arg.c_str()));
  args.push_back(nullptr);
  writeCoverageBeforeExec(), execv(args[0], args.data());  // argv[0] is an absolute path: never a PATH search
  _exit(EXIT_CANNOT_EXEC);  // GCOVR_EXCL_LINE: runs only after a failed exec, past the counters written above
}

// Kills what is left of the agent's process group, but only while the group surely has a member, the unreaped agent
// or a process holding a pipe, so that its id cannot have been reused. Once both pipes have closed and the agent is
// reaped, the group may be empty and its id another program's.
inline void killGroupWhileAlive(pid_t group, bool reaped, bool pipeHeld) {
  if (pipeHeld || !reaped) kill(-group, SIGKILL);
}

// Starts the agent in its own process group with stdout and stderr on `pipes` (the parent keeps the read ends).
// Returns why it could not start, or nothing with `pid` set.
[[nodiscard]] inline std::optional<RunResult> startPosix(const std::vector<std::string> &argv,
                                                         const std::filesystem::path &cwd,
                                                         const std::vector<std::string> &unset,
                                                         std::array<PosixPipe, 2> &pipes, pid_t &pid) {
  // A failed exec in the forked child can only show as exit status 127, so the reason is found out here first.
  if (access(argv[0].c_str(), X_OK) != 0) {
    return RunResult{"", "could not start " + fileName(argv[0]) + ": " + std::strerror(errno)};
  }
  if (!openPipe(pipes[0]) || !openPipe(pipes[1])) return posixFailure("pipe");
  pid = fork();
  if (pid < 0) return posixFailure("fork");
  if (pid == 0) execChild(argv, cwd, unset, pipes);
  setpgid(pid, pid);
  for (PosixPipe &p : pipes) p.write.reset();
  return std::nullopt;
}

// One round: waits up to POLL_INTERVAL_MS for output, reads what each open stream has and closes a stream that has
// ended. Returns false when poll itself failed.
[[nodiscard]] inline bool readReadyStreams(std::array<pollfd, 2> &fds, std::array<PosixPipe, 2> &pipes,
                                           OutputSink &sink, std::size_t &openStreams) {
  if (poll(fds.data(), static_cast<nfds_t>(fds.size()), POLL_INTERVAL_MS) < 0) return errno == EINTR;
  std::array<char, READ_CHUNK_BYTES> buffer{};
  for (std::size_t stream = 0; stream < fds.size(); stream++) {
    pollfd &fd = fds.at(stream);
    if (fd.fd < 0 || (fd.revents & (POLLIN | POLLHUP | POLLERR)) == 0) continue;
    const ssize_t got = read(fd.fd, buffer.data(), buffer.size());
    if (got > 0) {
      sink.append(stream, std::string_view(buffer.data(), static_cast<std::size_t>(got)));
      continue;
    }
    pipes.at(stream).read.reset();
    fd.fd = -1;
    openStreams--;
  }
  return true;
}

[[nodiscard]] inline RunResult runPosix(const std::vector<std::string> &argv, const std::filesystem::path &cwd,
                                        const std::vector<std::string> &unset, const RunLimits &limits) {
  std::array<PosixPipe, 2> pipes;  // stdout, stderr
  pid_t pid = -1;
  if (std::optional<RunResult> failed = startPosix(argv, cwd, unset, pipes, pid)) return *failed;

  OutputSink sink(limits.outputBytes);
  const Clock::time_point deadline = Clock::now() + limits.timeout;
  std::optional<Clock::time_point> graceEnd;
  bool timedOut = false;
  int status = 0;
  std::array<pollfd, 2> fds{{{pipes[0].read.get(), POLLIN, 0}, {pipes[1].read.get(), POLLIN, 0}}};
  std::size_t openStreams = fds.size();
  while (openStreams > 0 && !sink.overflowed()) {
    if (!graceEnd && waitpid(pid, &status, WNOHANG) == pid) graceEnd = Clock::now() + limits.pipeGrace;
    // Once the agent has exited only the grace applies: the deadline is for an agent that does not answer.
    if (Clock::now() >= graceEnd.value_or(deadline)) {
      timedOut = !graceEnd;
      break;
    }
    if (!readReadyStreams(fds, pipes, sink, openStreams)) break;
  }
  killGroupWhileAlive(pid, graceEnd.has_value(), openStreams > 0);
  if (!graceEnd) waitpid(pid, &status, 0);
  const std::string failure(describeEnd(sink, timedOut));
  return {failure.empty() ? sink.combined() : "", failure};
}

#endif

}  // namespace detail

// std::filesystem::path built from, and read back as, UTF-8. On Windows a path made from a std::string reads it in
// the ANSI code page, so a folder name outside it would turn into a different, missing folder.
[[nodiscard]] inline std::filesystem::path pathFromUtf8(const std::string &text) {
#ifdef _WIN32
  return {detail::widen(text)};
#else
  return {text};
#endif
}

[[nodiscard]] inline std::string utf8FromPath(const std::filesystem::path &path) {
#ifdef _WIN32
  return detail::narrow(path.wstring());
#else
  return path.string();
#endif
}

// Runs argv (argv[0] an absolute path) in a fresh empty folder, without the `unset` environment variables.
[[nodiscard]] inline RunResult runCommand(const std::vector<std::string> &argv, const std::vector<std::string> &unset,
                                          const RunLimits &limits) {
  const detail::RunDir dir;
  if (dir.path().empty()) return {"", "could not create a work folder for the agent"};
#ifdef _WIN32
  return detail::runWin32(argv, dir.path(), unset, limits);
#else
  return detail::runPosix(argv, dir.path(), unset, limits);
#endif
}

}  // namespace gnomus
