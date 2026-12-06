// AI coding agent CLIs as opponents (ports/SPEC.md): detection without running a model, the exact prompt,
// the argv that runs each CLI, and a strict parse of the reply against the legal moves. Agent output is
// untrusted text: only a legal move ever comes out of it.
#pragma once

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <memory>
#include <optional>
#include <ostream>
#include <regex>
#include <sstream>
#include <string>
#include <string_view>
#include <system_error>
#include <vector>

#include "chess.hpp"
#include "process.hpp"

#ifndef _WIN32
#include <unistd.h>
#endif

namespace gnomus {

inline constexpr std::string_view NO_AGENT = "No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)";
inline constexpr std::size_t SNIPPET_CHARS = 120;

// argv is binary + pre + prompt + post.
struct Agent {
  std::string id;
  std::string binary;  // looked up on PATH
  std::string name;
  std::vector<std::string> pre;
  std::vector<std::string> post;
  std::vector<std::string> authVariables;
  std::vector<std::string> authPaths;  // relative to the home folder
  std::string insideVariable;          // set when this program runs inside the agent
};

[[nodiscard]] inline const std::vector<Agent> &agentTable() {
  static const std::vector<Agent> table = {
    // GCOVR_EXCL_START: GCC 15 gives this row's first line only the unwind cleanup that runs if a later row throws
    {"claude", "claude", "Claude Code", {"-p"}, {"--output-format", "text"}, {"ANTHROPIC_API_KEY"},
     {".claude.json", ".claude"}, "CLAUDECODE"},
    // GCOVR_EXCL_STOP
    {"codex", "codex", "Codex CLI", {"exec"}, {}, {"OPENAI_API_KEY"}, {".codex/auth.json"}, ""},
    {"gemini", "gemini", "Gemini CLI", {"-p"}, {}, {"GEMINI_API_KEY"}, {".gemini"}, ""},
  };
  return table;
}

// The "inside an agent" markers, removed from every agent run's environment.
[[nodiscard]] inline std::vector<std::string> insideVariables() {
  std::vector<std::string> names;
  for (const Agent &a : agentTable())
    if (!a.insideVariable.empty()) names.push_back(a.insideVariable);
  return names;
}

using EnvLookup = std::function<std::optional<std::string>(const std::string &name)>;

// Every string inside the program is UTF-8. On Windows the narrow environment is in the ANSI code page, which
// cannot hold every folder name (a profile named Женя, an npm folder under it), so the wide one is read instead.
[[nodiscard]] inline std::optional<std::string> processEnv(const std::string &name) {
#ifdef _WIN32
  wchar_t *raw = nullptr;
  std::size_t size = 0;
  const bool failed = _wdupenv_s(&raw, &size, detail::widen(name).c_str()) != 0;
  const std::unique_ptr<wchar_t, decltype(&std::free)> value(raw, &std::free);
  if (failed || !value) return std::nullopt;
  return detail::narrow(value.get());
#else
  const char *value = std::getenv(name.c_str());
  if (!value) return std::nullopt;
  return std::string(value);
#endif
}

[[nodiscard]] inline bool envSet(const EnvLookup &env, const std::string &name) {
  const std::optional<std::string> value = env(name);
  return value && !value->empty();
}

#ifdef _WIN32
inline constexpr char PATH_SEPARATOR = '\\';
inline constexpr char PATH_LIST_SEPARATOR = ';';
#else
inline constexpr char PATH_SEPARATOR = '/';
inline constexpr char PATH_LIST_SEPARATOR = ':';
#endif

// Only absolute PATH entries are searched, so a CLI (or a node) dropped in the current folder is never run.
[[nodiscard]] inline bool absoluteDir(std::string_view dir) {
#ifdef _WIN32
  const auto slash = [](char ch) { return ch == '\\' || ch == '/'; };
  const bool drive =
      dir.size() >= 3 && std::isalpha(static_cast<unsigned char>(dir[0])) && dir[1] == ':' && slash(dir[2]);
  const bool unc = dir.size() >= 2 && slash(dir[0]) && slash(dir[1]);
  return drive || unc;
#else
  return !dir.empty() && dir[0] == '/';
#endif
}

[[nodiscard]] inline bool isExecutableFile(const std::filesystem::path &path) {
  std::error_code error;
  const bool regular = std::filesystem::is_regular_file(path, error);
#ifdef _WIN32
  return regular;
#else
  return regular && access(path.c_str(), X_OK) == 0;
#endif
}

// Windows looks for <bin>.exe, .cmd, .bat (npm installs most agent CLIs as .cmd shims), never the bare name:
// Windows cannot run a file without an extension, and npm puts a POSIX shell script there.
[[nodiscard]] inline std::vector<std::string> agentSuffixes() {
#ifdef _WIN32
  return {".exe", ".cmd", ".bat"};
#else
  return {""};
#endif
}

// Only node.exe on Windows: a node.cmd from a version manager would put the prompt through cmd.exe.
[[nodiscard]] inline std::vector<std::string> nodeSuffixes() {
#ifdef _WIN32
  return {".exe"};
#else
  return {""};
#endif
}

// The first executable <dir>/<bin><suffix> over the absolute entries of a PATH value, or "".
[[nodiscard]] inline std::string findOnPath(const std::string &bin, const std::string &pathList,
                                            const std::vector<std::string> &suffixes) {
  std::istringstream dirs(pathList);
  for (std::string dir; std::getline(dirs, dir, PATH_LIST_SEPARATOR);) {
    if (!absoluteDir(dir)) continue;
    for (const std::string &suffix : suffixes) {
      const std::filesystem::path candidate = pathFromUtf8(dir) / pathFromUtf8(bin + suffix);
      if (isExecutableFile(candidate)) return utf8FromPath(candidate);
    }
  }
  return "";
}

[[nodiscard]] inline std::string findNode(const EnvLookup &env) {
  return findOnPath("node", env("PATH").value_or(""), nodeSuffixes());
}

struct Detected {
  const Agent *agent;
  std::string path;  // "" when the CLI is not installed
  bool ready;        // installed and signed in
  bool active;       // this program runs inside it
};

// HOME, else USERPROFILE, when it is an absolute path: joined to an empty or relative home, an auth marker would be
// looked for in the working directory, where a project's own .claude/ folder would pass for a sign-in.
[[nodiscard]] inline std::optional<std::string> homeDir(const EnvLookup &env) {
  for (const char *name : {"HOME", "USERPROFILE"}) {
    std::optional<std::string> home = env(name);
    if (!home || home->empty()) continue;
    return absoluteDir(*home) ? home : std::nullopt;
  }
  return std::nullopt;
}

[[nodiscard]] inline bool signedIn(const Agent &a, const EnvLookup &env) {
  const auto variable = [&](const std::string &name) { return envSet(env, name); };
  if (std::any_of(a.authVariables.begin(), a.authVariables.end(), variable)) return true;
  const std::optional<std::string> home = homeDir(env);
  return home && std::any_of(a.authPaths.begin(), a.authPaths.end(), [&](const std::string &relative) {
           std::error_code error;
           return std::filesystem::exists(pathFromUtf8(*home) / pathFromUtf8(relative), error);
         });
}

// Every known agent, the one this program runs inside first. Never runs a model.
[[nodiscard]] inline std::vector<Detected> detectAgents(const EnvLookup &env) {
  std::vector<Detected> found;
  for (const Agent &a : agentTable()) {
    const std::string path = findOnPath(a.binary, env("PATH").value_or(""), agentSuffixes());
    const bool active = !a.insideVariable.empty() && envSet(env, a.insideVariable);
    found.push_back({&a, path, !path.empty() && signedIn(a, env), active});
  }
  const auto activeFirst = [](const Detected &x, const Detected &y) { return x.active && !y.active; };
  std::stable_sort(found.begin(), found.end(), activeFirst);
  return found;
}

[[nodiscard]] inline bool allMissing(const std::vector<Detected> &agents) {
  return std::all_of(agents.begin(), agents.end(), [](const Detected &d) { return d.path.empty(); });
}

// One line per agent: <id> <ready|installed|missing>[ active] <path or ->
inline void printAgents(const std::vector<Detected> &agents, std::ostream &out) {
  for (const Detected &d : agents) {
    const char *state = d.path.empty() ? "missing" : d.ready ? "ready" : "installed";
    out << d.agent->id << ' ' << state << (d.active ? " active" : "") << ' ' << (d.path.empty() ? "-" : d.path) << "\n";
  }
  if (allMissing(agents)) out << NO_AGENT << "\n";
}

[[nodiscard]] inline std::string lower(std::string text) {
  std::transform(text.begin(), text.end(), text.begin(),
                 [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
  return text;
}

using FileReader = std::function<std::optional<std::string>(const std::string &path)>;

[[nodiscard]] inline std::optional<std::string> readFile(const std::string &path) {
  std::ifstream in(pathFromUtf8(path), std::ios::binary);
  if (!in) return std::nullopt;
  return std::string(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
}

struct CommandLine {
  std::vector<std::string> argv;
  std::string error;  // why the agent cannot run; argv is empty then
};

// The argv that runs an agent found at `path`. npm .cmd/.bat shims (Windows) run their JS target with
// `node`, never through cmd.exe (it breaks the multi-line prompt and reads < > as redirection); any other
// batch file, and a shim that cannot be read, is refused.
[[nodiscard]] inline CommandLine commandFor(const std::string &path, const std::vector<std::string> &args,
                                            const FileReader &read, const std::string &node) {
  const std::string extension = lower(path.substr(path.size() - std::min<std::size_t>(path.size(), 4)));
  std::vector<std::string> argv{path};
  if (extension == ".cmd" || extension == ".bat") {
    static const std::regex target("\"%~?dp0%\\\\([^\"]+\\.[cm]?js)\"", std::regex::icase);
    const std::string text = read(path).value_or("");
    std::smatch hit;
    if (!std::regex_search(text, hit, target))
      return {{}, fileName(path) + " is a batch file gnomus chess cannot run safely; install the CLI's native binary"};
    if (node.empty()) return {{}, "node is not on PATH, so the npm shim cannot run"};
    const std::size_t slash = path.find_last_of("/\\");
    argv = {node, slash == std::string::npos ? hit.str(1) : path.substr(0, slash) + PATH_SEPARATOR + hit.str(1)};
  }
  argv.insert(argv.end(), args.begin(), args.end());
  return {argv, ""};
}

// One attempt (ports/SPEC.md): the agent's output when it exited, or why the attempt failed. A failed attempt
// keeps no output and is never read for a move.
struct AgentReply {
  std::string output;
  std::string failure;
};

using AgentRunner = std::function<AgentReply(const Detected &agent, const std::vector<std::string> &args)>;

[[nodiscard]] inline AgentReply runAgent(const Detected &agent, const std::vector<std::string> &args,
                                         const EnvLookup &env) {
  const CommandLine command = commandFor(agent.path, args, readFile, findNode(env));
  if (!command.error.empty()) return {"", command.error};
  RunResult result = runCommand(command.argv, insideVariables(), AGENT_LIMITS);
  if (!result.failure.empty()) return {"", std::move(result.failure)};
  return {std::move(result.output), ""};
}

namespace detail {

inline constexpr char32_t ESC = U'\x1b';
inline constexpr char32_t BEL = U'\x07';
inline constexpr char32_t SPACE = U' ';

// C0 and C1 controls, DEL, and every other Unicode White_Space character (ports/SPEC.md).
[[nodiscard]] inline bool spaceOrControl(char32_t ch) {
  return ch < SPACE || inRange(ch, 0x7F, 0x9F) || ch == 0xA0 || ch == 0x1680 || inRange(ch, 0x2000, 0x200A) ||
         ch == 0x2028 || ch == 0x2029 || ch == 0x202F || ch == 0x205F || ch == 0x3000;
}

// The end of a CSI whose body starts at `i`: parameters 0-?, intermediates space-/, then one final byte @-~.
// `none` when the final byte is missing, since a CSI without it is no CSI.
[[nodiscard]] inline std::size_t csiEnd(const std::u32string &text, std::size_t i, std::size_t none) {
  while (i < text.size() && inRange(text[i], U'0', U'?')) i++;
  while (i < text.size() && inRange(text[i], U' ', U'/')) i++;
  return i < text.size() && inRange(text[i], U'@', U'~') ? i + 1 : none;
}

// The end of an OSC whose body starts at `i`: up to and including BEL or ESC \, or up to a lone ESC or the end.
[[nodiscard]] inline std::size_t oscEnd(const std::u32string &text, std::size_t i) {
  while (i < text.size() && text[i] != BEL && text[i] != ESC) i++;
  if (i < text.size() && text[i] == BEL) return i + 1;
  return i + 1 < text.size() && text[i + 1] == U'\\' ? i + 2 : i;
}

// Where the CSI or OSC that starts at `at` ends; `at` itself when none starts there.
[[nodiscard]] inline std::size_t escapeSequenceEnd(const std::u32string &text, std::size_t at) {
  if (text[at] != ESC || at + 1 >= text.size()) return at;
  if (text[at + 1] == U'[') return csiEnd(text, at + 2, at);
  return text[at + 1] == U']' ? oscEnd(text, at + 2) : at;
}

}  // namespace detail

// Agent output is hostile (ports/SPEC.md): it is decoded as UTF-8, CSI and OSC sequences go, then every other
// control character and every Unicode space becomes U+0020. The result is valid UTF-8.
[[nodiscard]] inline std::string cleanOutput(const std::string &raw) {
  const std::u32string text = detail::decodeUtf8(raw);
  std::string out;
  for (std::size_t i = 0; i < text.size();) {
    if (const std::size_t end = detail::escapeSequenceEnd(text, i); end != i) {
      i = end;
      continue;
    }
    detail::appendUtf8(out, detail::spaceOrControl(text[i]) ? detail::SPACE : text[i]);
    i++;
  }
  return out;
}

// Drops markdown and quote noise anywhere, and trailing check marks.
[[nodiscard]] inline std::string bareSan(const std::string &text) {
  std::string out;
  std::copy_if(text.begin(), text.end(), std::back_inserter(out),
               [](char ch) { return std::string_view("*`\"'.").find(ch) == std::string_view::npos; });
  while (!out.empty() && (out.back() == '+' || out.back() == '#')) out.pop_back();
  return out;
}

// The legal move written as SAN (check marks optional, 0-0 allowed) or UCI, if there is one.
[[nodiscard]] inline std::optional<Move> findMove(Chess &c, const std::vector<Move> &legal, const std::string &text) {
  std::string want = bareSan(text);
  if (want == "0-0") want = "O-O";
  if (want == "0-0-0") want = "O-O-O";
  if (want.empty()) return std::nullopt;
  const auto named = std::find_if(legal.begin(), legal.end(),
                                  [&](const Move &m) { return bareSan(c.san(m)) == want || uci(m) == lower(want); });
  if (named == legal.end()) return std::nullopt;
  return *named;
}

// The legal move named after the first "MOVE:" (any case) in agent output, if there is one.
[[nodiscard]] inline std::optional<Move> parseAgentMove(const std::string &raw, Chess &c,
                                                        const std::vector<Move> &legal) {
  constexpr std::string_view marker = "move:";
  const std::string text = cleanOutput(raw);
  const std::size_t found = lower(text).find(marker);
  if (found == std::string::npos) return std::nullopt;
  // After cleaning, U+0020 is the only space.
  const std::size_t start = text.find_first_not_of(' ', found + marker.size());
  if (start == std::string::npos) return std::nullopt;
  return findMove(c, legal, text.substr(start, text.find(' ', start) - start));
}

[[nodiscard]] inline std::string joined(const std::vector<std::string> &items, std::string_view separator) {
  std::string out;
  for (std::size_t i = 0; i < items.size(); i++) out.append(i ? separator : "").append(items[i]);
  return out;
}

[[nodiscard]] inline std::vector<std::string> sanList(Chess &c, const std::vector<Move> &moves) {
  std::vector<std::string> names;
  names.reserve(moves.size());
  for (const Move &m : moves) names.push_back(c.san(m));
  return names;
}

// The exact prompt of ports/SPEC.md. Everything in it is generated by the engine, never copied from input.
[[nodiscard]] inline std::string agentPrompt(Chess &c, const std::vector<std::string> &history,
                                             const std::vector<Move> &legal) {
  return std::string("You are playing chess as ") + (c.turn == WHITE ? "White" : "Black") +
         " in a game against a human. Do not use any tools.\n"
         "Position (FEN): " + c.fen() + "\n"
         "Moves so far: " + (history.empty() ? "(none)" : joined(history, " ")) + "\n"
         "Legal moves: " + joined(sanList(c, legal), ", ") + "\n"
         "Reply with exactly one line: MOVE: <one move copied from the legal moves list>";
}

// Agent output for the fallback line: cleaned, runs of spaces collapsed, trimmed, then cut to its first
// SNIPPET_CHARS characters (not bytes: a UTF-8 continuation byte belongs to the character before it).
[[nodiscard]] inline std::string snippet(const std::string &raw) {
  std::string collapsed;
  for (const char ch : cleanOutput(raw))
    if (ch != ' ' || (!collapsed.empty() && collapsed.back() != ' ')) collapsed += ch;
  if (!collapsed.empty() && collapsed.back() == ' ') collapsed.pop_back();
  std::size_t characters = 0;
  for (std::size_t i = 0; i < collapsed.size(); i++) {
    const auto byte = static_cast<unsigned char>(collapsed[i]);
    const bool starts = (byte & detail::CONTINUATION_MASK) != detail::CONTINUATION_LOW;
    if (starts && characters++ == SNIPPET_CHARS) return collapsed.substr(0, i);
  }
  return collapsed;
}

}  // namespace gnomus
