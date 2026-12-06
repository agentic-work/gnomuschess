# Third-party notices

gnomus chess is MIT licensed (see [LICENSE](LICENSE)). The web build and the apps redistribute the
components below; their licences travel with them.

| Component | Used for | Licence |
|---|---|---|
| [three.js](https://github.com/mrdoob/three.js) | 3D rendering | MIT |
| [Capacitor](https://github.com/ionic-team/capacitor) (`@capacitor/core`, `ios`, `android`) | iOS and Android shells | MIT |
| [Mona Sans](https://github.com/github/mona-sans) via `@fontsource-variable/mona-sans` | UI font | SIL Open Font License 1.1 |
| [Martian Mono](https://github.com/evilmartians/mono) via `@fontsource-variable/martian-mono` | Monospace font | SIL Open Font License 1.1 |
| GitHub mark (Octicons `mark-github`) | Source link icon | MIT (Octicons); used only to link to this repository on GitHub |

The full licence texts, with each project's copyright notice, ship inside each package in `node_modules/`
(`LICENSE` / `OFL.txt`); keep them with any redistributed copy.

## Algorithms and data

- The engine's piece-square tables (`src/ai.js`, copied into every port) are Tomasz Michniewski's
  "Simplified Evaluation Function", as published on the Chess Programming Wiki.
- The perft reference counts in `ports/SPEC.md` are the standard positions from the Chess Programming
  Wiki "Perft Results" page.
