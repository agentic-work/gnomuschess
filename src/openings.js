// Small opening book: SAN move prefixes -> name + a short historical note. An opening that more than one move order
// reaches lists every order in one entry, so its note is written once.
/** @typedef {{ moves: string[], name: string, note: string }} Opening */
/** @type {Array<[moves: string | string[], name: string, note: string]>} */
const BOOK = [
  ['e4', "King's Pawn Opening", 'The most popular first move in chess. Bobby Fischer called 1.e4 "best by test".'],
  ['d4', "Queen's Pawn Opening", 'Leads to slower, more strategic positions than 1.e4.'],
  ['c4', 'English Opening', 'Named after Howard Staunton, who played it in his 1843 match against Saint-Amant.'],
  ['Nf3', 'Zukertort / Réti Opening', 'A flexible first move that keeps every pawn structure option open.'],
  ['f4', "Bird's Opening", 'Named after the 19th-century English player Henry Bird.'],
  ['e4 e5', 'Open Game', 'Classical symmetrical start; most romantic-era games began this way.'],
  ['e4 e5 Nf3 Nc6 Bc4', 'Italian Game',
    'One of the oldest recorded openings, analysed by Gioachino Greco in the early 1600s.'],
  ['e4 e5 Nf3 Nc6 Bc4 Bc5', 'Giuoco Piano', '"The quiet game" in Italian: both sides aim bishops at the weak f-pawns.'],
  ['e4 e5 Nf3 Nc6 Bc4 Bc5 b4', 'Evans Gambit',
    'Invented by Captain William Evans in the 1820s; White sacrifices a pawn for rapid development.'],
  ['e4 e5 Nf3 Nc6 Bc4 Nf6', 'Two Knights Defence', 'A sharp, counter-attacking reply that invites tactics around f7.'],
  ['e4 e5 Nf3 Nc6 Bb5', 'Ruy Lopez',
    'Named after the Spanish priest Ruy López de Segura, who analysed it in 1561. ' +
    'Still a world-championship mainstay.'],
  ['e4 e5 Nf3 Nc6 d4', 'Scotch Game', 'Named after an 1824 correspondence match between Edinburgh and London.'],
  ['e4 e5 Nf3 Nf6', "Petrov's Defence",
    'Also called the Russian Game, after the 19th-century master Alexander Petrov. Known as very solid.'],
  ['e4 e5 Nf3 d6', 'Philidor Defence',
    'Named after François-André Danican Philidor, the 18th-century master who called pawns "the soul of chess".'],
  ['e4 e5 f4', "King's Gambit",
    'The romantic-era favourite. The famous "Immortal Game" (Anderssen vs Kieseritzky, London 1851) began this way.'],
  ['e4 e5 Nc3', 'Vienna Game', 'Developed by Viennese players in the 19th century; often leads to a delayed f4 push.'],
  ['e4 c5', 'Sicilian Defence',
    'The most popular and combative answer to 1.e4; Black fights for the centre asymmetrically.'],
  ['e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6', 'Sicilian Najdorf',
    'Named after Miguel Najdorf; a favourite weapon of both Bobby Fischer and Garry Kasparov.'],
  ['e4 e6', 'French Defence',
    'Named after an 1834 correspondence match in which the Paris team used it against London.'],
  ['e4 c6', 'Caro-Kann Defence',
    'Named after Horatio Caro and Marcus Kann, who analysed it in 1886. Famous for its solidity.'],
  ['e4 d5', 'Scandinavian Defence', 'One of the oldest recorded openings; it appears in a game from Valencia in 1475.'],
  ['e4 Nf6', "Alekhine's Defence",
    'Brought into master play by future world champion Alexander Alekhine in 1921. ' +
    'Black provokes White\'s pawns forward.'],
  ['e4 d6 d4 Nf6', 'Pirc Defence',
    'Named after the Slovenian grandmaster Vasja Pirc; Black lets White build a centre, then attacks it.'],
  ['d4 d5 c4', "Queen's Gambit",
    'Appears in the Göttingen manuscript of around 1490. White offers a wing pawn for central control.'],
  ['d4 d5 c4 e6', "Queen's Gambit Declined",
    'A classical, rock-solid response that dominated early world-championship matches.'],
  ['d4 d5 c4 dxc4', "Queen's Gambit Accepted", 'Black takes the pawn but usually returns it to get free development.'],
  ['d4 d5 c4 c6', 'Slav Defence', 'Supports d5 with the c-pawn while keeping the light-squared bishop free.'],
  [['d4 d5 Bf4', 'd4 Nf6 Bf4'], 'London System',
    'A low-theory setup popular at every level, including with Magnus Carlsen.'],
  ['d4 Nf6 c4 g6', "King's Indian Defence",
    'A hypermodern counter-attacking defence used by both Fischer and Kasparov.'],
  ['d4 Nf6 c4 g6 Nc3 d5', 'Grünfeld Defence',
    'Introduced by Ernst Grünfeld in 1922; Black strikes at White\'s centre immediately.'],
  ['d4 Nf6 c4 e6 Nc3 Bb4', 'Nimzo-Indian Defence',
    'Named after Aron Nimzowitsch, a pioneer of hypermodern chess. Black controls e4 with pieces, not pawns.'],
  ['d4 f5', 'Dutch Defence', 'An aggressive, unbalanced reply that fights for e4 with the f-pawn.'],
  ['Nf3 d5 c4', 'Réti Opening', 'Named after Richard Réti, who famously beat Capablanca with it at New York 1924.'],
  // The one made-up entry, and it says so.
  ['a4 a5 h4 h5', 'Gnomus Gambit',
    'A house joke, not theory: four rook-pawn moves and no development, named after gnomus.ai, ' +
    'where this game was built. Every other opening in this book is real.'],
];
// Source-only footnote: there is no Blitzbaud Gambit in the book. If there were, it would be 1. e4 and then turning
// the radio on at https://blitzbaud.com, which is the only opening this author plays at 2 a.m.
const ENTRIES = BOOK.flatMap(([orders, name, note]) =>
  [orders].flat().map(moves => ({ moves: moves.split(' '), name, note })));

/**
 * The longest book line the game so far begins with.
 * @param {readonly string[]} sanHistory
 * @returns {Opening | null}
 */
export function openingFor(sanHistory) {
  const played = sanHistory.map(s => s.replace(/[+#]$/, ''));
  /** @type {Opening | null} */
  let best = null;
  for (const e of ENTRIES) {
    if (e.moves.length > (best?.moves.length ?? 0) && e.moves.every((m, i) => m === played[i])) best = e;
  }
  return best;
}
