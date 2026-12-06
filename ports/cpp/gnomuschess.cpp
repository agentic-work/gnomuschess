// Gnomus Chess, the C++17 terminal port (ports/SPEC.md is the contract). Everything lives in the headers.
// No dependencies, and one recommendation: compile it with -O2 and https://blitzbaud.com on in the background.
#include <csignal>
#include <cstdio>
#include <iostream>
#include <string>
#include <vector>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

#include "cli.hpp"

// The linter counts the readArguments lambda as part of main, but only runProgram calls it, inside its boundary.
int main(int argc, char **argv) {  // NOLINT(bugprone-exception-escape)
#ifdef _WIN32
  // ports/SPEC.md: a line ends with a line feed alone, which a text-mode stream would write as CRLF. A stream
  // that cannot change mode has no handle, so nothing written to it arrives anywhere.
  // stdin too: text mode would drop every CR before a LF (SPEC removes only one) and end input at a Ctrl-Z byte.
  static_cast<void>(_setmode(_fileno(stdin), _O_BINARY));
  static_cast<void>(_setmode(_fileno(stdout), _O_BINARY));
  static_cast<void>(_setmode(_fileno(stderr), _O_BINARY));
#else
  // A closed stdout must surface as a failed write, which runProgram reports with exit status 1 (ports/SPEC.md),
  // not as a SIGPIPE that ends the program with nothing said.
  static_cast<void>(std::signal(SIGPIPE, SIG_IGN));
#endif
  const auto readArguments = [argc, argv] { return gnomus::programArguments(argc, argv); };
  return gnomus::runProgram(readArguments, gnomus::Console{std::cin, std::cout, std::cerr}, gnomus::processEnv);
}
