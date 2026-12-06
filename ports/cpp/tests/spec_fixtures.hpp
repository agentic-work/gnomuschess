// The tables every port is tested against: the perft table in ports/SPEC.md and the strict FEN cases in
// ports/fen-cases.txt. The build passes GNOMUS_PORTS_DIR, the absolute path of ports/.
#pragma once

#include <cstdint>
#include <fstream>
#include <regex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "agents.hpp"

#ifndef GNOMUS_PORTS_DIR
#error "GNOMUS_PORTS_DIR must name the ports/ folder (the Makefile and CMakeLists.txt define it)"
#endif

namespace support {

struct PerftRow {
  std::string fen;
  std::vector<std::uint64_t> nodes;  // nodes[i] is the count at depth i + 1
};

struct FenCase {
  bool accept;
  std::string reason;
  std::string fen;
};

inline std::vector<std::string> portsFileLines(const std::string &name) {
  std::ifstream file(std::string(GNOMUS_PORTS_DIR) + "/" + name);
  if (!file) throw std::runtime_error("cannot read ports/" + name);
  std::vector<std::string> lines;
  for (std::string line; std::getline(file, line);) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    lines.push_back(line);
  }
  return lines;
}

// Rows of the perft table; depths must run 1, 2, 3... in each row.
inline std::vector<PerftRow> specPerftRows() {
  static const std::regex row(R"(^\| `([^`]+)` \| ((?:\d+:\d+ ?)+) \|$)");
  std::vector<PerftRow> rows;
  for (const std::string &line : portsFileLines("SPEC.md")) {
    std::smatch match;
    if (!std::regex_match(line, match, row)) continue;
    PerftRow parsed{match[1].str(), {}};
    std::istringstream pairs(match[2].str());
    for (std::string pair; pairs >> pair;) {
      const std::size_t colon = pair.find(':');
      if (std::stoul(pair.substr(0, colon)) != parsed.nodes.size() + 1)
        throw std::runtime_error("perft row depths must run 1, 2, 3...: " + line);
      parsed.nodes.push_back(std::stoull(pair.substr(colon + 1)));
    }
    rows.push_back(parsed);
  }
  if (rows.empty()) throw std::runtime_error("no perft table in ports/SPEC.md");
  return rows;
}

// fen-cases.txt writes a character it must not hold as itself (a tab, a no-break space, a space at the end of a
// line) as \u{hex}; this gives the FEN with each such escape as UTF-8.
inline std::string unescapeFen(const std::string &fen) {
  static const std::string open = "\\u{";
  std::string out;
  std::size_t at = 0;
  for (std::size_t escape = fen.find(open); escape != std::string::npos; escape = fen.find(open, at)) {
    const std::size_t close = fen.find('}', escape);
    if (close == std::string::npos) throw std::runtime_error("an escape without its } in: " + fen);
    out += fen.substr(at, escape - at);
    const std::size_t digits = escape + open.size();
    gnomus::detail::appendUtf8(out, static_cast<char32_t>(std::stoul(fen.substr(digits, close - digits), nullptr, 16)));
    at = close + 1;
  }
  return out + fen.substr(at);
}

// `verdict | reason | FEN` lines; lines starting with # and blank lines are not cases.
inline std::vector<FenCase> fenCases() {
  static const std::string separator = " | ";
  std::vector<FenCase> cases;
  for (const std::string &line : portsFileLines("fen-cases.txt")) {
    if (line.find_first_not_of(" \t") == std::string::npos || line[0] == '#') continue;
    const std::size_t first = line.find(separator);
    const std::size_t second = first == std::string::npos ? first : line.find(separator, first + separator.size());
    const std::string verdict = line.substr(0, first);
    if (second == std::string::npos || line.find(separator, second + separator.size()) != std::string::npos ||
        (verdict != "accept" && verdict != "refuse"))
      throw std::runtime_error("not a FEN case: " + line);
    cases.push_back({verdict == "accept", line.substr(first + separator.size(), second - first - separator.size()),
                     unescapeFen(line.substr(second + separator.size()))});
  }
  return cases;
}

}  // namespace support
