# Contributing

Thanks for helping. The full standard is [docs/ENGINEERING.md](docs/ENGINEERING.md); this page is the short version.

## Set up

```sh
npm ci                                   # Node 24
python -m pip install --require-hashes -r ports/python/requirements-dev.txt   # Python port tools (3.11+)
```

The other ports need their toolchains: Go 1.22+, Rust 1.88+, .NET 10, and a C++17 compiler.
Each folder's `AGENTS.md` lists its layout and commands.

## Make a change

1. Write the failing test first, run it, and check it fails for the reason you expect.
2. Make it pass with the smallest change, then tidy with the tests green.
3. Fixing a bug? The test that reproduces it is part of the fix.
4. Run the checks for every area you touched:

```sh
npm run lint && npm run typecheck && npm run test:coverage && npm run test:browser   # web, bridge, coach
(cd ports/python && ruff check . && ruff format --check . && mypy && coverage run -m unittest discover && coverage report)
(cd ports/go && gofmt -l . && go vet ./... && go test -cover ./...)
(cd ports/rust && cargo fmt --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --release --locked)
dotnet test ports/csharp.Tests
make -C ports/cpp test
```

Each suite fails below its coverage floor, which is 100% in most places. A line that cannot run in tests needs an
inline exclusion with its reason; keep them rare.

## Rules that are easy to miss

- `ports/SPEC.md` is a shared contract. Perft counts, `--about` text, the agent prompt and argv stay identical in
  all six engines; change it everywhere in one pull request or not at all. `node scripts/ci/conformance.mjs` checks.
- Never run a real AI agent CLI from a test. Use the fakes the suites already have.
- No sleeps in tests, no dependence on test order, fixed seeds for anything random.
- Comments explain why, not what.
- Copyright lines read exactly `Copyright (c) 2026 AgenticWork LLC`; a manifest's author field reads
  `AgenticWork LLC`. Commits carry no co-author trailers.

## Open a pull request

Fill in the template: Intent, AI assistance, Risk and Test evidence are checked by CI, and a bug fix names its
regression test. Keep pull requests small; one behaviour per change reviews best. The **6 release gate** check
must be green before merge.

Security problems go through [SECURITY.md](SECURITY.md), not a public issue.
