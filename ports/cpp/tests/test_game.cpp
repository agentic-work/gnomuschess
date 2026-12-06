// The terminal game, played start to finish with scripted human input and a scripted agent.
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

#include "check.hpp"
#include "game.hpp"
#include "support.hpp"

using gnomus::Detected;
using gnomus::GameOptions;
using gnomus::Players;

namespace {

// ports/SPEC.md pins the help line byte for byte.
constexpr std::string_view SPEC_HELP =
    "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.";

// An agent that answers with the given replies in turn, then with nothing.
struct ScriptedAgent {
  std::vector<std::string> replies;
  std::size_t calls = 0;

  gnomus::AgentRunner runner() {
    return [this](const Detected &, const std::vector<std::string> &) {
      return gnomus::AgentReply{calls < replies.size() ? replies[calls++] : std::string(), ""};
    };
  }
};

Detected readyClaude() { return {&gnomus::agentTable()[0], "/fake/claude", true, false}; }

Players players(ScriptedAgent &agent, std::vector<Detected> agents = {readyClaude()}) {
  return {std::move(agents), agent.runner(), support::firstTie()};
}

GameOptions against(const std::string &opponent, char human = gnomus::WHITE) {
  GameOptions options;
  options.opponent = opponent;
  options.human = human;
  options.depth = 1;
  return options;
}

std::string board(const gnomus::Chess &c) {
  std::ostringstream out;
  gnomus::printBoard(c, out);
  return out.str();
}

bool contains(const std::string &text, const std::string &part) { return text.find(part) != std::string::npos; }

bool endsWith(const std::string &text, const std::string &tail) {
  return text.size() >= tail.size() && text.compare(text.size() - tail.size(), tail.size(), tail) == 0;
}

}  // namespace

TEST("game: an agent mates the human and the game announces the winner") {
  ScriptedAgent agent{{"MOVE: e5", "MOVE: Qh4#"}};
  const support::GameRun run = support::playScripted(against("claude"), players(agent), "f3\ng4\n");
  CHECK_EQ(run.code, 0);
  CHECK(contains(run.out, "Gnomus Chess: you play White against Claude Code."));
  CHECK(contains(run.out, "Claude Code is thinking...\nClaude Code plays e5\n"));
  CHECK(contains(run.out, "Claude Code plays Qh4#\n"));
  CHECK(endsWith(run.out, "Checkmate. Black wins.\n"));
  CHECK_EQ(agent.calls, std::size_t{2});
}

TEST("game: the human sees check on their turn") {
  ScriptedAgent agent{{"MOVE: e5", "MOVE: Qh4"}};
  const support::GameRun run = support::playScripted(against("claude"), players(agent), "f3\nKf2\nquit\n");
  CHECK(contains(run.out, "White to move (check): "));
}

TEST("game: help, about, moves, unknown input and blank lines leave the position alone") {
  ScriptedAgent unused;
  const support::GameRun run =
      support::playScripted(against("engine"), players(unused), "help\nabout\nmoves\nzz\n\nquit\n");
  CHECK_EQ(run.code, 0);
  CHECK(contains(run.out, std::string(SPEC_HELP) + "\n"));
  CHECK(contains(run.out, std::string(gnomus::ABOUT) + "\n"));
  CHECK(contains(run.out,
                 "Legal moves: Nc3, Na3, Nh3, Nf3, a3, a4, b3, b4, c3, c4, d3, d4, e3, e4, f3, f4, g3, g4, h3, h4\n"));
  CHECK(contains(run.out, "Not a legal move: zz. Type 'moves' to list them.\n"));
  CHECK(endsWith(run.out, board(gnomus::Chess()) + "White to move: "));
  CHECK_EQ(unused.calls, std::size_t{0});
}

TEST("game: undo takes back the last full turn, and says so when there is nothing to undo") {
  ScriptedAgent unused;
  const support::GameRun run = support::playScripted(against("engine"), players(unused), "undo\ne2e4\nundo\nquit\n");
  CHECK(contains(run.out, "Nothing to undo.\n"));
  CHECK(contains(run.out, "Gnomus engine plays "));
  CHECK(endsWith(run.out, board(gnomus::Chess()) + "White to move: "));
}

TEST("game: undo right after the computer's first move takes back just that move") {
  ScriptedAgent agent{{"MOVE: e4", "MOVE: d4"}};
  const support::GameRun run = support::playScripted(against("claude", gnomus::BLACK), players(agent), "undo\nquit\n");
  CHECK(contains(run.out, "Claude Code plays e4\n"));
  CHECK(contains(run.out, "Claude Code plays d4\n"));
  CHECK(!contains(run.out, "Nothing to undo."));
}

TEST("game: quit, exit and the end of input all end the game cleanly") {
  ScriptedAgent unused;
  for (const char *input : {"quit\n", "exit\n", "  quit  \n"}) {
    const support::GameRun run = support::playScripted(against("engine"), players(unused), input);
    CHECK_EQ(run.code, 0);
    CHECK(endsWith(run.out, "White to move: "));
  }
  const support::GameRun eof = support::playScripted(against("engine"), players(unused), "");
  CHECK_EQ(eof.code, 0);
  CHECK(endsWith(eof.out, "White to move: \n"));
}

TEST("game: an agent gets one retry, then the engine plays and the fallback line says why") {
  ScriptedAgent retried{{"no idea", "MOVE: e5"}};
  const support::GameRun saved = support::playScripted(against("claude"), players(retried), "e4\nquit\n");
  CHECK(contains(saved.out, "Claude Code plays e5\n"));
  CHECK_EQ(retried.calls, std::size_t{2});

  ScriptedAgent hopeless{{"I\n  cannot   play", "still \x1b[1mno\x1b[0m"}};
  const support::GameRun fallback = support::playScripted(against("claude"), players(hopeless), "e4\nquit\n");
  CHECK(contains(fallback.out, "claude did not answer with a legal move (still no); the engine plays instead.\n"
                               "Gnomus engine plays "));
  CHECK_EQ(hopeless.calls, std::size_t{2});
}

TEST("game: a failed attempt counts, and its reason is shown but never read for a move") {
  std::size_t calls = 0;
  Players p{{readyClaude()}, [&](const Detected &, const std::vector<std::string> &) {
              calls++;
              return gnomus::AgentReply{"", "could not start claude: MOVE: e5"};
            },
            support::firstTie()};
  const support::GameRun run = support::playScripted(against("claude"), p, "e4\nquit\n");
  CHECK_EQ(calls, std::size_t{2});
  CHECK(contains(run.out, "claude did not answer with a legal move (could not start claude: MOVE: e5); "
                          "the engine plays instead.\nGnomus engine plays "));
}

TEST("game: the agent is asked with the SPEC argv around the prompt") {
  std::vector<std::string> seen;
  Players p{{readyClaude()}, [&](const Detected &, const std::vector<std::string> &args) {
              seen = args;
              return gnomus::AgentReply{"MOVE: e5", ""};
            },
            support::firstTie()};
  static_cast<void>(support::playScripted(against("claude"), p, "e4\nquit\n"));
  CHECK_EQ(seen.size(), std::size_t{4});
  CHECK_EQ(seen[0], std::string("-p"));
  CHECK(seen[1].rfind("You are playing chess as Black", 0) == 0);
  CHECK(contains(seen[1], "Moves so far: e4\n"));
  CHECK_EQ(seen[2], std::string("--output-format"));
  CHECK_EQ(seen[3], std::string("text"));
}

TEST("interactive: asks for colour and opponent, and the agent opens as White") {
  ScriptedAgent agent{{"MOVE: e4"}};
  const GameOptions options;
  const support::GameRun run = support::playScripted(options, players(agent), "b\nclaude\nquit\n");
  CHECK(contains(run.out, "Play as (w)hite or (b)lack? [w] Opponent:\n"
                          "  engine (Gnomus engine)\n  claude (Claude Code)\nChoose [engine] "));
  CHECK(contains(run.out, "you play Black against Claude Code."));
  CHECK(contains(run.out, "Claude Code plays e4\n"));
}

TEST("interactive: the question lists every installed agent, and one that is signed out can be chosen") {
  ScriptedAgent agent{{"MOVE: e5"}};
  const Detected signedOut{&gnomus::agentTable()[1], "/fake/codex", false, false};
  const support::GameRun run =
      support::playScripted(GameOptions{}, players(agent, {signedOut}), "w\ncodex\ne4\nquit\n");
  CHECK(contains(run.out, "Opponent:\n  engine (Gnomus engine)\n  codex (Codex CLI, signed out)\nChoose [engine] "));
  CHECK(contains(run.out, "you play White against Codex CLI."));
}

TEST("interactive: an answer that names no listed opponent is the engine, and no answer means White") {
  ScriptedAgent unused;
  const GameOptions options;
  const Detected missing{&gnomus::agentTable()[1], "", false, false};
  for (const char *input : {"w\n1\nquit\n", "w\n2\nquit\n", "w\nnobody\nquit\n", "w\nauto\nquit\n", "w\nClaude\nquit\n",
                            "w\ncodex\nquit\n", "\n\nquit\n", ""}) {
    const support::GameRun run = support::playScripted(options, players(unused, {readyClaude(), missing}), input);
    CHECK_EQ(run.code, 0);
    CHECK(contains(run.out, "you play White against Gnomus engine."));
  }
}

TEST("input: a line is decoded as UTF-8 and trimmed of spaces and tabs only") {
  struct Row {
    std::string line;
    std::string expected;
  };
  const std::vector<Row> table = {
    {"\x81", "Not a legal move: \xEF\xBF\xBD. Type 'moves' to list them."},
    {std::string(100000, 'x'), "xxx. Type 'moves' to list them."},
    {"\xC2\xA0" "e4\xC2\xA0", "Not a legal move: \xC2\xA0" "e4\xC2\xA0. Type 'moves' to list them."},
    {"e4 please", "Not a legal move: e4 please. Type 'moves' to list them."},
    {" \te4\t ", "Gnomus engine plays Nc6"},
    {"e4\r", "Gnomus engine plays Nc6"},
  };
  ScriptedAgent unused;
  for (const Row &row : table) {
    const support::GameRun run = support::playScripted(against("engine"), players(unused), row.line + "\nquit\n");
    CHECK_EQ(run.code, 0);
    CHECK(contains(run.out, row.expected));
  }
}

TEST("interactive: an answer starting with b or B is Black") {
  ScriptedAgent unused;
  for (const char *input : {"b\n\nquit\n", "B\n\nquit\n", "black\n\nquit\n", "Black\n\nquit\n"}) {
    const support::GameRun run = support::playScripted(GameOptions{}, players(unused), input);
    CHECK(contains(run.out, "you play Black against Gnomus engine."));
  }
}

TEST("interactive: a colour alone still asks for the opponent, and an opponent alone means White") {
  ScriptedAgent unused;
  GameOptions colourOnly;
  colourOnly.human = gnomus::BLACK;
  const support::GameRun black = support::playScripted(colourOnly, players(unused), "\nquit\n");
  CHECK(black.out.rfind("Opponent:\n  engine (Gnomus engine)\n  claude (Claude Code)\n"
                        "Choose [engine] Gnomus Chess: you play Black", 0) == 0);
  const support::GameRun white = support::playScripted(against("engine"), players(unused), "quit\n");
  CHECK(white.out.rfind("Gnomus Chess: you play White against Gnomus engine.", 0) == 0);
}

TEST("opponent: unknown and uninstalled agents are refused with exit 2") {
  ScriptedAgent unused;
  const support::GameRun unknown = support::playScripted(against("nobody"), players(unused), "");
  CHECK_EQ(unknown.code, 2);
  CHECK_EQ(unknown.err, std::string("unknown opponent: 'nobody'\n"));
  const support::GameRun empty = support::playScripted(against(""), players(unused), "");
  CHECK_EQ(empty.code, 2);
  CHECK_EQ(empty.err, std::string("unknown opponent: ''\n"));
  const Detected missing{&gnomus::agentTable()[1], "", false, false};
  const support::GameRun absent = support::playScripted(against("codex"), players(unused, {missing}), "");
  CHECK_EQ(absent.code, 2);
  CHECK_EQ(absent.err, std::string("codex is not installed (not found on PATH)\n"));
}

TEST("opponent: auto picks the first ready agent, else the engine") {
  const Detected installed{&gnomus::agentTable()[1], "/fake/codex", false, false};
  CHECK(gnomus::resolveOpponent("auto", {installed, readyClaude()}).agent->agent->id == "claude");
  const gnomus::Resolved engine = gnomus::resolveOpponent("auto", {installed});
  CHECK(engine.agent == nullptr && engine.error.empty());
  CHECK(gnomus::resolveOpponent("engine", {readyClaude()}).agent == nullptr);
}

TEST("opponent: an installed agent that is not signed in can still be chosen by name") {
  const std::vector<Detected> agents{{&gnomus::agentTable()[1], "/fake/codex", false, false}};
  CHECK(gnomus::resolveOpponent("codex", agents).agent == &agents[0]);
}

TEST("game start: the no-agent hint when every agent is missing") {
  ScriptedAgent unused;
  const Detected missing{&gnomus::agentTable()[0], "", false, false};
  const support::GameRun run = support::playScripted(against("engine"), players(unused, {missing}), "quit\n");
  CHECK(run.out.rfind(std::string(gnomus::NO_AGENT) + "\nGnomus Chess: ", 0) == 0);
}

TEST("texts: game over lines and the banner") {
  CHECK_EQ(gnomus::gameOverText(gnomus::Status::Checkmate, gnomus::WHITE), std::string("Checkmate. Black wins.\n"));
  CHECK_EQ(gnomus::gameOverText(gnomus::Status::Checkmate, gnomus::BLACK), std::string("Checkmate. White wins.\n"));
  CHECK_EQ(gnomus::gameOverText(gnomus::Status::Stalemate, gnomus::WHITE), std::string("Stalemate. Draw.\n"));
  CHECK_EQ(gnomus::gameOverText(gnomus::Status::Draw, gnomus::BLACK), std::string("Draw.\n"));
  CHECK_EQ(gnomus::banner(gnomus::BLACK, "Codex CLI"),
           std::string("Gnomus Chess: you play Black against Codex CLI. Type a move (e4, Nf3, e2e4), or: moves, undo, "
                       "help, quit. Type 'about' for more.\n"));
}

TEST("board: white at the bottom, ranks and files labelled") {
  CHECK_EQ(board(gnomus::Chess("4k3/8/8/8/8/8/8/R3K3 w - - 0 1")), std::string("  8  . . . . k . . .\n"
                                                                              "  7  . . . . . . . .\n"
                                                                              "  6  . . . . . . . .\n"
                                                                              "  5  . . . . . . . .\n"
                                                                              "  4  . . . . . . . .\n"
                                                                              "  3  . . . . . . . .\n"
                                                                              "  2  . . . . . . . .\n"
                                                                              "  1  R . . . K . . .\n"
                                                                              "     a b c d e f g h\n"));
}

TEST("parsePositive: whole numbers of at least 1, written with digits only") {
  struct Row {
    const char *text;
    std::optional<int> value;
  };
  const std::vector<Row> table = {
    {"1", 1},           {"5", 5},           {"0012", 12},        {"999999999", 999999999},
    {"00000000000000000000000000002", 2},    {"0000000000999999999", 999999999},
    {"0", std::nullopt}, {"000", std::nullopt}, {"", std::nullopt}, {"2x", std::nullopt}, {"-1", std::nullopt},
    {"+3", std::nullopt}, {" 3", std::nullopt}, {"1000000000", std::nullopt},
  };
  for (const Row &row : table) CHECK(gnomus::parsePositive(row.text) == row.value);
}
