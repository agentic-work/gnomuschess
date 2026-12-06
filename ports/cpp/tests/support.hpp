// Fixtures shared by the unit tests: temp folders, scoped environment changes, a fake environment, and the
// path of this test binary, which doubles as the child process the process tests run.
#pragma once

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <map>
#include <memory>
#include <optional>
#include <random>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

#include "agents.hpp"
#include "game.hpp"

namespace support {

// Set once by main before any test runs.
inline std::string &selfExe() {
  static std::string path;
  return path;
}

// A new empty folder under the system temp folder, removed with everything in it.
class TempDir {
 public:
  TempDir() : TempDir(std::filesystem::temp_directory_path()) {}
  // A folder inside parent. Tests that need a path relative to the working directory make it there: Windows has
  // no relative path to another drive (CI keeps TEMP on C: and the checkout on D:).
  explicit TempDir(const std::filesystem::path &parent) {
    std::random_device entropy;
    const std::string name = "gnomus-test-" + std::to_string(entropy()) + std::to_string(entropy());
    path_ = parent / name;
    std::filesystem::create_directories(path_);
  }
  // remove_all with an error_code throws only bad_alloc, and terminating then is the right outcome.
  ~TempDir() {  // NOLINT(bugprone-exception-escape)
    std::error_code ignored;  // a stray temp folder must not fail a test that already reported
    std::filesystem::remove_all(path_, ignored);
  }
  TempDir(const TempDir &) = delete;
  TempDir &operator=(const TempDir &) = delete;
  TempDir(TempDir &&) = delete;
  TempDir &operator=(TempDir &&) = delete;

  [[nodiscard]] const std::filesystem::path &path() const { return path_; }

  // Names and returned paths are UTF-8, as every path inside the port is.
  [[nodiscard]] std::string file(const std::string &name) const {
    return gnomus::utf8FromPath(path_ / gnomus::pathFromUtf8(name));
  }

  // Writes `text` to <dir>/<name>, making folders as needed; `executable` sets the owner's exec bit.
  void write(const std::string &name, const std::string &text, bool executable = false) const {
    const std::filesystem::path target = path_ / gnomus::pathFromUtf8(name);
    std::filesystem::create_directories(target.parent_path());
    std::ofstream(target, std::ios::binary) << text;
    if (executable)
      std::filesystem::permissions(target, std::filesystem::perms::owner_exec, std::filesystem::perm_options::add);
  }

 private:
  std::filesystem::path path_;
};

// Sets (or, with nullopt, removes) a real process environment variable until the end of the scope. Both values
// are converted up front, so restoring the old one in the destructor cannot throw.
class ScopedEnv {
 public:
  ScopedEnv(const std::string &name, const std::optional<std::string> &value)
      : name_(native(name)), previous_(native(gnomus::processEnv(name))) {
    put(native(value));
  }
  ~ScopedEnv() { put(previous_); }
  ScopedEnv(const ScopedEnv &) = delete;
  ScopedEnv &operator=(const ScopedEnv &) = delete;
  ScopedEnv(ScopedEnv &&) = delete;
  ScopedEnv &operator=(ScopedEnv &&) = delete;

 private:
#ifdef _WIN32
  using NativeString = std::wstring;
  static NativeString native(const std::string &text) { return gnomus::detail::widen(text); }
#else
  using NativeString = std::string;
  static NativeString native(const std::string &text) { return text; }
#endif
  static std::optional<NativeString> native(const std::optional<std::string> &text) {
    if (!text) return std::nullopt;
    return native(*text);
  }

  // A change that did not happen would leave later tests reading the wrong environment, so it ends the run.
  void put(const std::optional<NativeString> &value) const noexcept {
#ifdef _WIN32
    const int status = _wputenv_s(name_.c_str(), value ? value->c_str() : L"");
#else
    const int status = value ? setenv(name_.c_str(), value->c_str(), 1) : unsetenv(name_.c_str());
#endif
    if (status == 0) return;
    static_cast<void>(std::fputs("ScopedEnv: the process environment could not be changed\n", stderr));
    std::abort();
  }
  NativeString name_;
  std::optional<NativeString> previous_;
};

// An environment holding exactly `values`.
inline gnomus::EnvLookup fakeEnv(std::map<std::string, std::string> values) {
  return [table = std::make_shared<const std::map<std::string, std::string>>(std::move(values))](
             const std::string &name) -> std::optional<std::string> {
    const auto found = table->find(name);
    if (found == table->end()) return std::nullopt;
    return found->second;
  };
}

// The first legal move as the engine names it, for scripted games.
inline gnomus::TiePicker firstTie() {
  return [](std::size_t) { return std::size_t{0}; };
}

// Runs a whole game with scripted input; returns {exit code, stdout, stderr}.
struct GameRun {
  int code;
  std::string out;
  std::string err;
};

inline GameRun playScripted(const gnomus::GameOptions &options, const gnomus::Players &players,
                            const std::string &input) {
  std::istringstream in(input);
  std::ostringstream out;
  std::ostringstream err;
  const int code = gnomus::playGame(options, players, gnomus::Console{in, out, err});
  return {code, out.str(), err.str()};
}

}  // namespace support
