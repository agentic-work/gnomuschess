#!/bin/bash
# Release builds of the compiled ports, where scripts/ci/conformance.mjs runs them. The conformance job builds
# through this script, ci.yml builds Go and C# through it, and for Rust and C++ it runs the build that ci.yml gates
# (cargo --release --locked, the Makefile and CMake targets), so the gate checks the binaries CI checks.
#   bash scripts/build-ports.sh [go] [rust] [cpp] [csharp]     (no argument: all four)
set -euo pipefail
cd "$(dirname "$0")/.."

exe=''
[ "${OS:-}" = Windows_NT ] && exe=.exe

build_go() {
  mkdir -p build/bin
  (cd ports/go && CGO_ENABLED=0 go build -trimpath -buildvcs=false -o "../../build/bin/go-gnomuschess$exe" .)
}

# The pinned toolchain comes from ports/rust/rust-toolchain.toml.
build_rust() {
  (cd ports/rust && cargo build --release --locked)
}

# The Makefile's binary target on POSIX, CMake (MSVC /W4 /WX) on Windows: the targets the C++ job gates.
build_cpp() {
  mkdir -p build/bin
  if [ -n "$exe" ]; then
    cmake -S ports/cpp -B build/cpp
    cmake --build build/cpp --config Release --target gnomuschess
    cp build/cpp/Release/gnomuschess.exe build/bin/cpp-gnomuschess.exe
  else
    make -C ports/cpp ../../build/ports/gnomuschess-cpp
    cp build/ports/gnomuschess-cpp build/bin/cpp-gnomuschess
  fi
}

build_csharp() {
  dotnet restore ports/csharp --locked-mode
  dotnet build ports/csharp -c Release -o build/csharp -warnaserror --no-restore
}

[ $# -eq 0 ] && set -- go rust cpp csharp
for port in "$@"; do
  case "$port" in
    go | rust | cpp | csharp) "build_$port" ;;
    *)
      echo "build-ports.sh: unknown port $port (go, rust, cpp, csharp)" >&2
      exit 2
      ;;
  esac
done
