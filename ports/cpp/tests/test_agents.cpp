// Agents: the SPEC table, detection from PATH and HOME, the argv each CLI runs with, and parsing replies.
#include <optional>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

#include "agents.hpp"
#include "check.hpp"
#include "support.hpp"

using gnomus::Chess;
using gnomus::Detected;
using gnomus::Move;

namespace {

// The id is a string_view by value: a const std::string& bound to a literal makes GCC 13's
// -Wdangling-reference think the returned row could point into that temporary (it points into agentTable()).
const gnomus::Agent &agent(std::string_view id) {
  for (const gnomus::Agent &a : gnomus::agentTable())
    if (a.id == id) return a;
  throw std::logic_error("no agent " + std::string(id));
}

const Detected &detected(const std::vector<Detected> &all, const std::string &id) {
  for (const Detected &d : all)
    if (d.agent->id == id) return d;
  throw std::logic_error("not detected: " + id);
}

// The file name an agent binary gets on this OS.
std::string binaryName(const std::string &bin) { return bin + gnomus::agentSuffixes()[0]; }

constexpr auto noFile = [](const std::string &) { return std::optional<std::string>(); };

std::string reply(const std::string &text) {
  Chess c("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  const std::optional<Move> m = gnomus::parseAgentMove(text, c, c.moves());
  return m ? c.san(*m) : "-";
}

}  // namespace

TEST("agents: ids, names, argv and markers are the SPEC table") {
  CHECK_EQ(gnomus::agentTable().size(), std::size_t{3});
  for (const gnomus::Agent &a : gnomus::agentTable()) CHECK_EQ(a.binary, a.id);
  const gnomus::Agent &claude = agent("claude");
  CHECK_EQ(claude.name, std::string("Claude Code"));
  CHECK(claude.pre == std::vector<std::string>{"-p"});
  CHECK(claude.post == (std::vector<std::string>{"--output-format", "text"}));
  CHECK(claude.authVariables == std::vector<std::string>{"ANTHROPIC_API_KEY"});
  CHECK(claude.authPaths == (std::vector<std::string>{".claude.json", ".claude"}));
  CHECK_EQ(claude.insideVariable, std::string("CLAUDECODE"));
  const gnomus::Agent &codex = agent("codex");
  CHECK_EQ(codex.name, std::string("Codex CLI"));
  CHECK(codex.pre == std::vector<std::string>{"exec"} && codex.post.empty());
  CHECK(codex.authPaths == std::vector<std::string>{".codex/auth.json"});
  const gnomus::Agent &gemini = agent("gemini");
  CHECK_EQ(gemini.name, std::string("Gemini CLI"));
  CHECK(gemini.authVariables == std::vector<std::string>{"GEMINI_API_KEY"} && gemini.insideVariable.empty());
  CHECK(gnomus::insideVariables() == std::vector<std::string>{"CLAUDECODE"});
}

// npm puts its shims under the user's profile, whose name can be outside the ANSI code page on Windows.
TEST("detect: finds an agent in a folder whose name is not ASCII, and reports its path as UTF-8") {
  const support::TempDir root;
  const std::string folder = "José Женя 中文";
  root.write(folder + "/" + binaryName("claude"), "", true);
  const std::string bin = root.file(folder);
  const std::vector<Detected> found = gnomus::detectAgents(support::fakeEnv({{"PATH", bin}}));
  CHECK_EQ(detected(found, "claude").path, bin + gnomus::PATH_SEPARATOR + binaryName("claude"));
}

TEST("detect: an auth marker under a home folder whose name is not ASCII counts") {
  const support::TempDir bin;
  const support::TempDir root;
  bin.write(binaryName("codex"), "", true);
  root.write("Женя/.codex/auth.json", "{}");
  const std::vector<Detected> found = gnomus::detectAgents(
      support::fakeEnv({{"PATH", gnomus::utf8FromPath(bin.path())}, {"HOME", root.file("Женя")}}));
  CHECK(detected(found, "codex").ready);
}

TEST("detect: nothing on PATH means every agent is missing and nothing is active") {
  for (const Detected &d : gnomus::detectAgents(support::fakeEnv({}))) {
    CHECK(d.path.empty());
    CHECK(!d.ready && !d.active);
  }
}

TEST("detect: installed needs the binary on PATH, ready also needs a non-empty key or a home marker") {
  const support::TempDir bin;
  const support::TempDir home;
  bin.write(binaryName("claude"), "", true);
  bin.write(binaryName("codex"), "", true);
  bin.write(binaryName("gemini"), "", true);
  home.write(".codex/auth.json", "{}");
  const std::vector<Detected> found = gnomus::detectAgents(support::fakeEnv(
      {{"PATH", bin.path().string()}, {"HOME", home.path().string()}, {"GEMINI_API_KEY", "k"},
       {"ANTHROPIC_API_KEY", ""}}));
  CHECK_EQ(detected(found, "claude").path, (bin.path() / binaryName("claude")).string());
  CHECK(!detected(found, "claude").ready);
  CHECK(detected(found, "codex").ready);
  CHECK(detected(found, "gemini").ready);
}

TEST("detect: USERPROFILE is the home folder when HOME is unset or empty") {
  const support::TempDir bin;
  const support::TempDir home;
  bin.write(binaryName("claude"), "", true);
  home.write(".claude.json", "{}");
  const std::string path = bin.path().string();
  const std::vector<Detected> profileOnly =
      gnomus::detectAgents(support::fakeEnv({{"PATH", path}, {"HOME", ""}, {"USERPROFILE", home.path().string()}}));
  CHECK(detected(profileOnly, "claude").ready);
  CHECK(!detected(gnomus::detectAgents(support::fakeEnv({{"PATH", path}})), "claude").ready);
}

TEST("detect: a home folder that is not absolute finds no auth marker") {
  const support::TempDir bin;
  const support::TempDir home(std::filesystem::current_path());
  bin.write(binaryName("claude"), "", true);
  home.write(".claude.json", "{}");
  const std::string relative = std::filesystem::relative(home.path()).string();
  REQUIRE(!relative.empty() && !gnomus::absoluteDir(relative));
  const std::vector<Detected> found =
      gnomus::detectAgents(support::fakeEnv({{"PATH", bin.path().string()}, {"HOME", relative}}));
  CHECK(!detected(found, "claude").ready);
  CHECK(!detected(found, "claude").path.empty());
}

TEST("detect: the agent this program runs inside sorts first and is marked active") {
  const std::vector<Detected> found = gnomus::detectAgents(support::fakeEnv({{"CLAUDECODE", "1"}}));
  CHECK_EQ(found[0].agent->id, std::string("claude"));
  CHECK(found[0].active);
  CHECK(!gnomus::detectAgents(support::fakeEnv({{"CLAUDECODE", ""}}))[0].active);
}

TEST("detect: an agent that is not the active one keeps table order") {
  std::vector<std::string> ids;
  for (const Detected &d : gnomus::detectAgents(support::fakeEnv({}))) ids.push_back(d.agent->id);
  CHECK(ids == (std::vector<std::string>{"claude", "codex", "gemini"}));
}

TEST("path: relative PATH entries are never searched") {
  CHECK(!gnomus::absoluteDir(""));
  CHECK(!gnomus::absoluteDir("."));
  CHECK(!gnomus::absoluteDir("bin"));
  const support::TempDir dir;
  CHECK(gnomus::absoluteDir(dir.path().string()));
#ifdef _WIN32
  CHECK(gnomus::absoluteDir("C:\\tools"));
  CHECK(gnomus::absoluteDir("c:/tools"));
  CHECK(gnomus::absoluteDir("\\\\server\\share"));
  CHECK(!gnomus::absoluteDir("C:tools"));
  CHECK(!gnomus::absoluteDir("\\tools"));
#else
  CHECK(gnomus::absoluteDir("/usr/bin"));
#endif
}

TEST("path: the first matching absolute entry wins, and a missing binary is an empty path") {
  const support::TempDir planted(std::filesystem::current_path());
  const support::TempDir first;
  const support::TempDir second;
  planted.write(binaryName("tool"), "", true);
  second.write(binaryName("tool"), "", true);
  // A relative entry that does resolve, from the current folder, to a folder holding the binary.
  const std::string relative = std::filesystem::relative(planted.path()).string();
  CHECK(!relative.empty() && !gnomus::absoluteDir(relative));
  const std::string list = relative + gnomus::PATH_LIST_SEPARATOR + first.path().string() +
                           gnomus::PATH_LIST_SEPARATOR + second.path().string();
  CHECK_EQ(gnomus::findOnPath("tool", list, gnomus::agentSuffixes()), (second.path() / binaryName("tool")).string());
  first.write(binaryName("tool"), "", true);
  CHECK_EQ(gnomus::findOnPath("tool", list, gnomus::agentSuffixes()), (first.path() / binaryName("tool")).string());
  CHECK_EQ(gnomus::findOnPath("absent", list, gnomus::agentSuffixes()), std::string());
}

TEST("path: a folder with the binary's name is not the binary") {
  const support::TempDir dir;
  dir.write(binaryName("tool") + "/inside", "");
  CHECK_EQ(gnomus::findOnPath("tool", dir.path().string(), gnomus::agentSuffixes()), std::string());
}

#ifdef _WIN32
TEST("path (Windows): .exe before .cmd before .bat, and never the bare name") {
  const support::TempDir dir;
  const std::string list = dir.path().string();
  dir.write("tool", "");
  CHECK_EQ(gnomus::findOnPath("tool", list, gnomus::agentSuffixes()), std::string());
  dir.write("tool.bat", "");
  CHECK_EQ(gnomus::findOnPath("tool", list, gnomus::agentSuffixes()), (dir.path() / "tool.bat").string());
  dir.write("tool.cmd", "");
  CHECK_EQ(gnomus::findOnPath("tool", list, gnomus::agentSuffixes()), (dir.path() / "tool.cmd").string());
  dir.write("tool.exe", "");
  CHECK_EQ(gnomus::findOnPath("tool", list, gnomus::agentSuffixes()), (dir.path() / "tool.exe").string());
}
#else
TEST("path (POSIX): a file without the exec bit is not a binary") {
  const support::TempDir dir;
  dir.write("tool", "");
  CHECK_EQ(gnomus::findOnPath("tool", dir.path().string(), gnomus::agentSuffixes()), std::string());
}
#endif

// A node.cmd shim earlier on PATH would run the prompt through cmd.exe.
TEST("node: only a real node binary runs npm shims, never node.cmd or node.bat") {
  const support::TempDir dir;
  dir.write("node.cmd", "", true);
  dir.write("node.bat", "", true);
  const gnomus::EnvLookup env = support::fakeEnv({{"PATH", dir.path().string()}});
  CHECK_EQ(gnomus::findNode(env), std::string());
  dir.write("node" + gnomus::nodeSuffixes()[0], "", true);
  const std::string node = dir.file("node" + gnomus::nodeSuffixes()[0]);
  CHECK_EQ(gnomus::findNode(env), node);
  CHECK_EQ(gnomus::findNode(support::fakeEnv({})), std::string());
}

TEST("agents list: one line per agent, then the no-agent hint when all are missing") {
  const auto &table = gnomus::agentTable();
  std::ostringstream none;
  gnomus::printAgents({{&table[0], "", false, true}, {&table[1], "", false, false}}, none);
  CHECK_EQ(none.str(), "claude missing active -\ncodex missing -\n" + std::string(gnomus::NO_AGENT) + "\n");
  std::ostringstream some;
  gnomus::printAgents(
      {{&table[0], "/x/claude", true, false}, {&table[2], "/x/gemini", false, false}, {&table[1], "", false, false}},
      some);
  CHECK_EQ(some.str(), std::string("claude ready /x/claude\ngemini installed /x/gemini\ncodex missing -\n"));
}

TEST("command: a native binary runs as is with its arguments") {
  const gnomus::CommandLine c = gnomus::commandFor("/bin/claude", {"-p", "x"}, noFile, "/usr/bin/node");
  CHECK(c.error.empty());
  CHECK(c.argv == (std::vector<std::string>{"/bin/claude", "-p", "x"}));
}

TEST("command: npm shims run their JS target with node, for every target form") {
  struct Row {
    const char *shim;
    const char *target;
  };
  const std::vector<Row> table = {
    {R"("%dp0%\node_modules\a\cli.js" %*)", R"(node_modules\a\cli.js)"},
    {R"("%~dp0%\node_modules\b\cli.cjs" %*)", R"(node_modules\b\cli.cjs)"},
    {R"("%DP0%\c.mjs" %*)", "c.mjs"},
  };
  for (const Row &row : table) {
    const gnomus::FileReader read = [&](const std::string &) { return std::optional<std::string>(row.shim); };
    const gnomus::CommandLine c = gnomus::commandFor("D:/npm/codex.cmd", {"exec", "a <b>\nc"}, read, "N");
    CHECK(c.error.empty());
    const std::string target = std::string("D:/npm") + gnomus::PATH_SEPARATOR + row.target;
    CHECK(c.argv == (std::vector<std::string>{"N", target, "exec", "a <b>\nc"}));
  }
}

TEST("command: a shim with no folder runs its target relative to nothing") {
  const gnomus::FileReader read = [](const std::string &) { return std::optional<std::string>(R"("%dp0%\x.js")"); };
  CHECK(gnomus::commandFor("x.BAT", {}, read, "N").argv == (std::vector<std::string>{"N", "x.js"}));
}

TEST("command: batch files without a JS target, unreadable shims and a missing node are refused") {
  const gnomus::FileReader plain = [](const std::string &) { return std::optional<std::string>("echo hi"); };
  const gnomus::CommandLine batch = gnomus::commandFor("C:/tools/claude.bat", {}, plain, "N");
  CHECK(batch.argv.empty());
  const std::string refusal = " is a batch file gnomus chess cannot run safely; install the CLI's native binary";
  CHECK_EQ(batch.error, "claude.bat" + refusal);
  const gnomus::CommandLine unreadable = gnomus::commandFor("C:/tools/claude.cmd", {}, noFile, "N");
  CHECK_EQ(unreadable.error, "claude.cmd" + refusal);
  const gnomus::FileReader shim = [](const std::string &) { return std::optional<std::string>(R"("%dp0%\x.js")"); };
  CHECK_EQ(gnomus::commandFor("C:/tools/claude.cmd", {}, shim, "").error,
           std::string("node is not on PATH, so the npm shim cannot run"));
}

TEST("readFile: a path is UTF-8, so a shim under a folder whose name is not ASCII is read") {
  const support::TempDir dir;
  dir.write("中文/claude.cmd", "shim");
  CHECK_EQ(gnomus::readFile(dir.file("中文/claude.cmd")).value_or(""), std::string("shim"));
}

TEST("processEnv: a value outside the ANSI code page comes back as UTF-8") {
  const std::string value = "/Users/Женя/AppData/Roaming/npm";
  const support::ScopedEnv path("GNOMUS_TEST_UTF8", value);
  CHECK_EQ(gnomus::processEnv("GNOMUS_TEST_UTF8").value_or(""), value);
}

TEST("readFile: whole contents, or nothing for a missing file") {
  const support::TempDir dir;
  dir.write("shim.cmd", "line1\r\nline2");
  CHECK_EQ(gnomus::readFile(dir.file("shim.cmd")).value_or(""), std::string("line1\r\nline2"));
  CHECK(!gnomus::readFile((dir.path() / "absent").string()));
}

TEST("runAgent: an agent that exits gives its output, whatever its exit status") {
  const Detected self{&gnomus::agentTable()[0], support::selfExe(), true, false};
  const gnomus::EnvLookup env = support::fakeEnv({});
  const gnomus::AgentReply streams = gnomus::runAgent(self, {"--child", "streams"}, env);
  CHECK_EQ(streams.output, std::string("to stdout\nto stderr\n"));
  CHECK_EQ(streams.failure, std::string());
  const gnomus::AgentReply failed = gnomus::runAgent(self, {"--child", "move-and-exit", "3"}, env);
  CHECK_EQ(failed.output, std::string("MOVE: e4\n"));
  CHECK_EQ(failed.failure, std::string());
}

TEST("runAgent: a refused batch file is a failed attempt with no output") {
  const support::TempDir dir;
  dir.write("claude.bat", "echo hi");
  const Detected batch{&gnomus::agentTable()[0], dir.file("claude.bat"), true, false};
  const gnomus::AgentReply reply = gnomus::runAgent(batch, {}, support::fakeEnv({}));
  CHECK_EQ(reply.output, std::string());
  CHECK(reply.failure.rfind("claude.bat is a batch file", 0) == 0);
}

TEST("parse: the first MOVE: line names a legal move in SAN or UCI, any case for MOVE:") {
  struct Row {
    const char *reply;
    const char *san;
  };
  const std::vector<Row> table = {
    {"MOVE: e5", "e5"},
    {"MOVE: **Nf6**", "Nf6"},
    {"\x1b[2mauto mode: no questions will be asked\x1b[0m\nMOVE: c5", "c5"},
    {"move: e7e5", "e5"},
    {"Move: `Nf6`.", "Nf6"},
    {"MOVE:\n\t d5", "d5"},
    {"MOVE: \"Nc6+\"", "Nc6"},
    {"thinking...\nMOVE: d6\nMOVE: e5", "d6"},
    {"MOVE: G8F6", "Nf6"},
    {"MOVE:\xc2\xa0Nf6", "Nf6"},
    {"MOVE:\xe3\x80\x80Nf6", "Nf6"},
    {"MOVE: Nf6\xc2\xa0please", "Nf6"},
    {"MOVE: \xef\xbb\xbfNf6", "-"},
    {"MOVE: Ke9", "-"},
    {"MOVE: nf6", "-"},
    {"MOVE: ", "-"},
    {"MOVE: ***", "-"},
    {"You've hit your weekly limit", "-"},
    {"", "-"},
  };
  for (const Row &row : table) CHECK_EQ(reply(row.reply), std::string(row.san));
}

TEST("findMove: 0-0 and 0-0-0 mean castling, and only when legal") {
  Chess c("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
  const std::vector<Move> legal = c.moves();
  const std::optional<Move> kingside = gnomus::findMove(c, legal, "0-0");
  const std::optional<Move> queenside = gnomus::findMove(c, legal, "0-0-0");
  REQUIRE(kingside && queenside);
  CHECK_EQ(gnomus::uci(*kingside), std::string("e1g1"));
  CHECK_EQ(gnomus::uci(*queenside), std::string("e1c1"));
  Chess start;
  CHECK(!gnomus::findMove(start, start.moves(), "0-0"));
}

// The hostile reply every suite and evals/ share: a title-setting OSC, alternate-screen and clear-screen CSIs, an
// 8-bit CSI (U+009B, UTF-8 C2 9B), BEL characters and a private-mode CSI inside the move itself.
constexpr const char *HOSTILE = "\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \xc2\x9b"
                                "31m bell\x07 MOVE: \x1b[?25he4";

TEST("cleanOutput: escape sequences go and every other control character becomes a space") {
  CHECK_EQ(gnomus::cleanOutput(HOSTILE), std::string(" hello   31m bell  MOVE: e4"));
  CHECK_EQ(gnomus::cleanOutput("\x1b[1;31mred\x1b[0m plain"), std::string("red plain"));
  CHECK_EQ(gnomus::cleanOutput("\x1b]8;;https://x\x1b\\link\x1b]8;;\x1b\\"), std::string("link"));
  CHECK_EQ(gnomus::cleanOutput("tail\x1b[12"), std::string("tail [12"));
  CHECK_EQ(gnomus::cleanOutput("osc\x1b]0;never ended"), std::string("osc"));
  CHECK_EQ(gnomus::cleanOutput("end\x1b"), std::string("end "));
  CHECK_EQ(gnomus::cleanOutput("tab\tnew\nline\x7f"), std::string("tab new line "));
  // Characters of two, three and four bytes come out as they went in.
  const std::string beyondAscii = "caf\xc3\xa9 \xe2\x82\xac \xf0\x9f\x98\x80";
  CHECK_EQ(gnomus::cleanOutput(beyondAscii), beyondAscii);
}

TEST("cleanOutput: every Unicode White_Space character becomes a space, and nothing else does") {
  CHECK_EQ(gnomus::cleanOutput("a\xc2\xa0\xe1\x9a\x80\xe2\x80\x80\xe2\x80\x85\xe2\x80\x8a\xe2\x80\xa8\xe2\x80\xa9"
                               "\xe2\x80\xaf\xe2\x81\x9f\xe3\x80\x80" "b"),
           std::string("a          b"));
  CHECK_EQ(gnomus::cleanOutput("a\xef\xbb\xbf\xe2\x80\x8b" "b"), std::string("a\xef\xbb\xbf\xe2\x80\x8b" "b"));
}

// One ill-formed sequence of each kind the suites share: a truncated four-byte sequence, an encoded surrogate, an
// overlong NUL, a byte UTF-8 never uses, truncated three- and four-byte sequences, lead bytes followed by a
// continuation byte out of their range (F4, E0), and a lead byte at the end.
TEST("cleanOutput: each maximal invalid UTF-8 subsequence becomes one U+FFFD, raw C1 bytes included") {
  const std::string replacement = "\xef\xbf\xbd";
  std::string expected;
  for (const char ch : std::string("a?b???c??d?e?f??g?h??i?")) expected += ch == '?' ? replacement : std::string(1, ch);
  CHECK_EQ(gnomus::cleanOutput("a\xf0\x9f\x98" "b\xed\xa0\x80" "c\xc0\x80" "d\xff" "e\xe1\x80" "f\xf4\x90"
                               "g\xf1\x80\x80" "h\xe0\x80" "i\xc2"),
           expected);
  CHECK_EQ(gnomus::cleanOutput("\x9b" "31mhi"), replacement + "31mhi");
}

TEST("parse: a move behind a private-mode escape sequence is read") {
  CHECK_EQ(reply("MOVE: \x1b[?25he5"), std::string("e5"));
}

TEST("bareSan: strips quotes and markdown anywhere, check marks only at the end") {
  CHECK_EQ(gnomus::bareSan("**`Qh4#`**."), std::string("Qh4"));
  CHECK_EQ(gnomus::bareSan("'e4'+"), std::string("e4"));
  CHECK_EQ(gnomus::bareSan("a+b"), std::string("a+b"));
}

TEST("snippet: cleaned, runs of spaces collapsed, trimmed, at most 120 characters") {
  CHECK_EQ(gnomus::snippet(HOSTILE), std::string("hello 31m bell MOVE: e4"));
  CHECK_EQ(gnomus::snippet("  I\n  cannot \x1b[1m play  "), std::string("I cannot play"));
  CHECK_EQ(gnomus::snippet(std::string(300, 'x')), std::string(120, 'x'));
  CHECK_EQ(gnomus::snippet(""), std::string());
}

TEST("snippet: the 120 characters are counted, not their UTF-8 bytes") {
  const auto euros = [](int count) {
    std::string text;
    for (int i = 0; i < count; i++) text += "\xe2\x82\xac";
    return text;
  };
  CHECK_EQ(gnomus::snippet(euros(200)), euros(120));
}

TEST("text helpers: lower and joined") {
  CHECK_EQ(gnomus::lower("MoVe:"), std::string("move:"));
  CHECK_EQ(gnomus::joined({"a", "", "c"}, ", "), std::string("a, , c"));
  CHECK_EQ(gnomus::joined({}, ", "), std::string());
}

TEST("prompt: the exact SPEC text, with history and every legal move in SAN") {
  Chess c("4k3/8/8/8/8/8/8/4K2R b K - 0 1");
  const std::string prompt = gnomus::agentPrompt(c, {"e4", "e5"}, c.moves());
  CHECK_EQ(prompt, std::string("You are playing chess as Black in a game against a human. Do not use any tools.\n"
                               "Position (FEN): 4k3/8/8/8/8/8/8/4K2R b K - 0 1\n"
                               "Moves so far: e4 e5\n"
                               "Legal moves: Kf8, Kd8, Ke7, Kf7, Kd7\n"
                               "Reply with exactly one line: MOVE: <one move copied from the legal moves list>"));
  Chess start;
  const std::string first = gnomus::agentPrompt(start, {}, start.moves());
  CHECK(first.find("as White") != std::string::npos);
  CHECK(first.find("Moves so far: (none)\n") != std::string::npos);
}
