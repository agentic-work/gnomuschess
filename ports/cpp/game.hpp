// The terminal game: a human against the Gnomus engine or an AI coding agent CLI. All I/O goes through the
// Console, and agents, agent runs and engine tie-breaks are injected, so whole games play in tests.
#pragma once

#include <algorithm>
#include <istream>
#include <optional>
#include <ostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "agents.hpp"
#include "chess.hpp"
#include "engine.hpp"

namespace gnomus {

inline constexpr std::string_view ABOUT = "gnomus chess - https://github.com/agentic-work/gnomuschess\n"
                                          "  https://gnomus.ai - What do you want to make?";
inline constexpr std::string_view HELP =
    "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.";
inline constexpr std::string_view ENGINE_ID = "engine";
inline constexpr std::string_view ENGINE_NAME = "Gnomus engine";
inline constexpr int DEFAULT_DEPTH = 3;
inline constexpr int MAX_DEPTH = 5;
inline constexpr int AGENT_ATTEMPTS = 2;
inline constexpr int EXIT_USAGE = 2;  // a usage error or input the program refuses

struct Console {
  std::istream &in;
  std::ostream &out;
  std::ostream &err;
};

// What the command line chose; an option it left out is asked for (ports/SPEC.md).
struct GameOptions {
  std::optional<std::string> opponent;  // engine | auto | an agent id; "" is given, and refused
  std::optional<char> human;            // WHITE or BLACK
  int depth = DEFAULT_DEPTH;
};

struct Players {
  std::vector<Detected> agents;
  AgentRunner run;
  TiePicker pick;
};

// Whoever plays against the human: an agent, or the engine when `agent` is null.
struct Opponent {
  const Detected *agent;
  int depth;
  const AgentRunner &run;
  const TiePicker &pick;
};

// A whole number of at least 1 written with ASCII digits only, or nothing. Leading zeros do not count towards the
// digit cap, so "0002" is 2 however many zeros it has.
[[nodiscard]] inline std::optional<int> parsePositive(std::string_view text) {
  constexpr std::size_t digitsMax = 9;  // keeps the value inside int
  if (text.empty() || text.find_first_not_of("0123456789") != std::string_view::npos) return std::nullopt;
  const std::size_t significant = text.find_first_not_of('0');
  if (significant == std::string_view::npos || text.size() - significant > digitsMax) return std::nullopt;
  int value = 0;
  for (const char digit : text.substr(significant)) value = value * 10 + (digit - '0');
  return value;
}

[[nodiscard]] inline const char *sideName(char color) { return color == WHITE ? "White" : "Black"; }

[[nodiscard]] inline std::string banner(char human, std::string_view opponentName) {
  return std::string("Gnomus Chess: you play ") + sideName(human) + " against " + std::string(opponentName) +
         ". Type a move (e4, Nf3, e2e4), or: moves, undo, help, quit. Type 'about' for more.\n";
}

inline void printBoard(const Chess &c, std::ostream &out) {
  for (int rank = BOARD_WIDTH - 1; rank >= 0; rank--) {
    out << "  " << rank + 1 << " ";
    for (int file = 0; file < BOARD_WIDTH; file++) {
      const Piece &p = c.board[squareAt(file, rank)];
      out << ' ' << (p.type ? pieceLetter(p) : '.');
    }
    out << "\n";
  }
  out << "     a b c d e f g h\n";
}

[[nodiscard]] inline std::string gameOverText(Status status, char turn) {
  if (status == Status::Checkmate) return std::string("Checkmate. ") + sideName(opponent(turn)) + " wins.\n";
  return status == Status::Stalemate ? "Stalemate. Draw.\n" : "Draw.\n";
}

// The agent's move, asked for up to AGENT_ATTEMPTS times. When no legal move comes, the fallback line says why.
[[nodiscard]] inline std::optional<Move> askAgent(Chess &c, const Detected &agent, const AgentRunner &run,
                                                  const std::vector<std::string> &history, std::ostream &out) {
  out << agent.agent->name << " is thinking...\n" << std::flush;
  const std::vector<Move> legal = c.moves();
  std::vector<std::string> args = agent.agent->pre;
  args.push_back(agentPrompt(c, history, legal));
  args.insert(args.end(), agent.agent->post.begin(), agent.agent->post.end());
  std::string shown;  // the last attempt's output, or its failure, which is never read for a move
  for (int attempt = 0; attempt < AGENT_ATTEMPTS; attempt++) {
    const AgentReply reply = run(agent, args);
    if (!reply.failure.empty()) {
      shown = reply.failure;
      continue;
    }
    if (std::optional<Move> m = parseAgentMove(reply.output, c, legal)) return m;
    shown = reply.output;
  }
  out << agent.agent->id << " did not answer with a legal move (" << snippet(shown) << "); the engine plays instead.\n";
  return std::nullopt;
}

// Plays the computer's move (the agent's, else the engine's) and announces it as "<who> plays <SAN>".
inline void computerMove(Chess &c, const Opponent &opponent, std::vector<std::string> &history, std::ostream &out) {
  std::optional<Move> chosen = opponent.agent ? askAgent(c, *opponent.agent, opponent.run, history, out) : std::nullopt;
  const std::string who = chosen ? opponent.agent->agent->name : std::string(ENGINE_NAME);
  if (!chosen) chosen = bestMove(c, opponent.depth, opponent.pick);
  if (!chosen) throw std::logic_error("the computer was asked to move in a finished game");
  const std::string san = c.san(*chosen);
  out << who << " plays " << san << "\n";
  history.push_back(san);
  c.move(*chosen);
}

// One line of human input (ports/SPEC.md): the bytes up to a line feed, without a carriage return before it, as
// UTF-8 with U+FFFD, trimmed of spaces and tabs. Nothing at the end of input.
[[nodiscard]] inline std::optional<std::string> readLine(std::istream &in) {
  std::string line;
  if (!std::getline(in, line)) return std::nullopt;
  if (!line.empty() && line.back() == '\r') line.pop_back();
  line = validUtf8(line);
  const std::size_t first = line.find_first_not_of(" \t");
  if (first == std::string::npos) return std::string();
  return line.substr(first, line.find_last_not_of(" \t") - first + 1);
}

// An answer that starts with b or B is Black; anything else, the end of input included, is White.
[[nodiscard]] inline char askColour(Console io) {
  io.out << "Play as (w)hite or (b)lack? [w] " << std::flush;
  const std::string answer = readLine(io.in).value_or("");
  return !answer.empty() && (answer[0] == 'b' || answer[0] == 'B') ? BLACK : WHITE;
}

// Lists the engine and every installed agent by id and returns the id answered. An agent run can cost money, so an
// answer that names none of them, the empty one and the end of input included, is the engine (ports/SPEC.md).
[[nodiscard]] inline std::string askOpponent(const std::vector<Detected> &agents, Console io) {
  io.out << "Opponent:\n  " << ENGINE_ID << " (" << ENGINE_NAME << ")\n";
  for (const Detected &d : agents) {
    if (d.path.empty()) continue;
    io.out << "  " << d.agent->id << " (" << d.agent->name << (d.ready ? "" : ", signed out") << ")\n";
  }
  io.out << "Choose [" << ENGINE_ID << "] " << std::flush;
  const std::string answer = readLine(io.in).value_or("");
  const auto answered = [&](const Detected &d) { return !d.path.empty() && d.agent->id == answer; };
  return std::any_of(agents.begin(), agents.end(), answered) ? answer : std::string(ENGINE_ID);
}

struct Resolved {
  const Detected *agent = nullptr;  // null for the engine
  std::string error;                // why the opponent cannot play, when not empty
};

// `auto` is the first ready agent (the one this program runs inside first), else the engine.
[[nodiscard]] inline Resolved resolveOpponent(const std::string &id, const std::vector<Detected> &agents) {
  const auto named = [&](const Detected &d) { return id == "auto" ? d.ready : d.agent->id == id; };
  const auto found = std::find_if(agents.begin(), agents.end(), named);
  if (id == ENGINE_ID || (id == "auto" && found == agents.end())) return {};
  if (found == agents.end()) return {nullptr, "unknown opponent: '" + id + "'"};
  if (found->path.empty()) return {nullptr, id + " is not installed (not found on PATH)"};
  return {&*found, ""};
}

// Applies one line of human input that is not quit: a command or a move.
inline void humanTurn(Chess &c, std::vector<std::string> &history, const std::string &input, std::ostream &out) {
  if (input.empty()) return;
  if (input == "help") {
    out << HELP << "\n";
  } else if (input == "about") {
    out << ABOUT << "\n";
  } else if (input == "moves") {
    out << "Legal moves: " << joined(sanList(c, c.moves()), ", ") << "\n";
  } else if (input == "undo") {
    // The human is to move, so the last move was the computer's: take it back, then the human's before it.
    if (!c.undo()) {
      out << "Nothing to undo.\n";
      return;
    }
    history.pop_back();
    if (c.undo()) history.pop_back();
  } else if (const std::optional<Move> m = findMove(c, c.moves(), input)) {
    history.push_back(c.san(*m));
    c.move(*m);
  } else {
    out << "Not a legal move: " << input << ". Type 'moves' to list them.\n";
  }
}

// Alternates the computer's moves and the human's input until the game ends, the human quits, input ends or
// output fails (which runProgram reports).
[[nodiscard]] inline int playMoves(char human, const Opponent &opponent, Console io) {
  Chess c;
  std::vector<std::string> history;
  while (io.out) {
    io.out << "\n";
    printBoard(c, io.out);
    const Status status = c.status();
    if (status != Status::Playing) {
      io.out << gameOverText(status, c.turn);
      return 0;
    }
    if (c.turn != human) {
      computerMove(c, opponent, history, io.out);
      continue;
    }
    io.out << sideName(c.turn) << " to move" << (c.inCheck() ? " (check)" : "") << ": " << std::flush;
    const std::optional<std::string> input = readLine(io.in);
    if (!input) {
      io.out << "\n";
      return 0;
    }
    if (*input == "quit" || *input == "exit") return 0;
    humanTurn(c, history, *input, io.out);
  }
  return 0;
}

// Plays one game, first asking for the colour when neither it nor the opponent was given, and for the opponent
// when it was not given (ports/SPEC.md). Returns the process exit code.
[[nodiscard]] inline int playGame(const GameOptions &options, const Players &players, Console io) {
  const bool asksColour = !options.human && !options.opponent;
  const char human = asksColour ? askColour(io) : options.human.value_or(WHITE);
  if (allMissing(players.agents)) io.out << NO_AGENT << "\n";
  const std::string opponent = options.opponent ? *options.opponent : askOpponent(players.agents, io);
  const Resolved resolved = resolveOpponent(opponent, players.agents);
  if (!resolved.error.empty()) {
    io.err << resolved.error << "\n";
    return EXIT_USAGE;
  }
  io.out << banner(human, resolved.agent ? std::string_view(resolved.agent->agent->name) : ENGINE_NAME);
  return playMoves(human, Opponent{resolved.agent, options.depth, players.run, players.pick}, io);
}

}  // namespace gnomus
