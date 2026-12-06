# Security

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button on this repository
(Security tab), or by email to contact@gnomus.ai. Do not open a public issue for a security problem.

The part most worth attacking is the local agent bridge (`server/bridge.js`): it starts AI coding agent CLIs on the
player's machine. Its rules are pinned by tests in `test/bridge.test.js` and the hostile-output evals in `evals/`.
Each terminal port runs agent CLIs under the same rules: no shell, an empty temporary folder, a time budget, a
1 MiB output cap and a process-tree kill (on Linux and macOS the C# port reaches only the processes still linked to
the agent; `docs/ENGINEERING.md` lists the gap).

Only the latest commit on `main` is supported. A fix lands with the test that reproduced the problem.

Web builds from `main` carry signed build provenance. To check that a downloaded `gnomuschess-web.tar.gz` was built
by this repository's workflow from a given commit:

```sh
gh attestation verify gnomuschess-web.tar.gz --repo agentic-work/gnomuschess
```
