using FsCheck;
using FsCheck.Fluent;
using Xunit;

namespace GnomusChess.Tests;

// Invariants over random games. Every property replays a fixed seed, so a run is the same on every machine;
// on failure FsCheck prints the shrunk input.
public class PropertyTests
{
    const int Cases = 200;
    const int MaxPicks = 120;

    static readonly string[] Openings =
    [
        Chess.Start,
        "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
        "8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1",
        "n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - - 0 1",
    ];

    static Config Seeded(ulong seed) =>
        Config.QuickThrowOnFailure.WithReplay(seed, 0x9E3779B97F4A7C15UL).WithMaxTest(Cases).WithQuietOnSuccess(true);

    // A random game: an opening, then each pick chooses one legal move (index modulo the move count).
    static readonly Arbitrary<(string Fen, int[] Picks)> Games =
        Gen.Elements(Openings)
            .Zip(Gen.Choose(0, 1 << 16).ArrayOf().Select(picks => picks.Take(MaxPicks).ToArray()))
            .ToArbitrary();

    // One character of a reachable position's FEN replaced by a character that matters to the parser.
    static readonly Arbitrary<((string Fen, int[] Picks) Game, int Position, char Replacement)> Corruptions =
        (from game in Games.Generator
         from position in Gen.Choose(0, 200)
         from replacement in Gen.Elements("x/ 9KkQq-e3w".ToCharArray())
         select (game, position, replacement)).ToArbitrary();

    static Chess Replay((string Fen, int[] Picks) script)
    {
        var game = new Chess(script.Fen);
        foreach (var pick in script.Picks)
        {
            var moves = game.Moves();
            if (moves.Count == 0) break;
            game.Move(moves[pick % moves.Count]);
        }
        return game;
    }

    [Fact]
    public void EveryReachedPositionRoundTripsThroughFen() =>
        Prop.ForAll(Games, script =>
        {
            var fen = Replay(script).Fen();

            Assert.True(Chess.ValidFen(fen), fen);
            Assert.Equal(fen, new Chess(fen).Fen());
        }).Check(Seeded(1));

    [Fact]
    public void LegalMovesArePseudoLegalAndNeverLeaveTheMoverInCheck() =>
        Prop.ForAll(Games, script =>
        {
            var game = Replay(script);
            var pseudo = game.Pseudo();

            foreach (var move in game.Moves())
            {
                Assert.Contains(move, pseudo);
                game.Make(move);
                Assert.True(Chess.ValidFen(game.Fen()), $"{move.Uci} leaves its own king in check");
                game.Unmake();
            }
        }).Check(Seeded(2));

    [Fact]
    public void MakeThenUnmakeRestoresThePosition() =>
        Prop.ForAll(Games, script =>
        {
            var game = Replay(script);
            var before = game.Fen();

            foreach (var move in game.Moves())
            {
                game.Make(move);
                game.Unmake();
                Assert.Equal(before, game.Fen());
            }
        }).Check(Seeded(3));

    // Perft position 4 and its mirror have identical counts; the same holds for every position.
    [Fact]
    public void TheColourMirroredPositionHasTheSameMoves() =>
        Prop.ForAll(Games, script =>
        {
            var game = Replay(script);

            var mirrored = new Chess(Mirror(game.Fen()));

            Assert.Equal(game.Moves().Count, mirrored.Moves().Count);
            Assert.Equal(new Chess(game.Fen()).Status(), mirrored.Status());
        }).Check(Seeded(4));

    [Fact]
    public void TheEngineAlwaysPicksALegalMove() =>
        Prop.ForAll(Games, script =>
        {
            var game = Replay(script);
            var legal = game.Moves().Select(move => move.Uci).ToList();

            var best = Engine.BestMove(game, 1, new Random(script.Picks.Length));

            Assert.Equal(legal.Count == 0, best is null);
            if (best is not null) Assert.Contains(best.Uci, legal);
        }).Check(Seeded(5));

    // Fuzzing the text boundaries: a corrupted FEN or agent reply is refused cleanly, never thrown on.
    [Fact]
    public void ACorruptedFenIsRefusedWithBadFenOrLoadsCleanly() =>
        Prop.ForAll(Corruptions, corruption =>
        {
            var text = Replay(corruption.Game).Fen();
            var at = corruption.Position % text.Length;
            var corrupted = text.Remove(at, 1).Insert(at, corruption.Replacement.ToString());

            if (Chess.ValidFen(corrupted)) Assert.True(Chess.ValidFen(new Chess(corrupted).Fen()));
            else Assert.Equal(Chess.BadFen, Assert.Throws<FormatException>(() => new Chess(corrupted)).Message);
        }).Check(Seeded(6));

    // Agent replies made of the characters a move claim is built from, with markdown, an escape and noise.
    static readonly Gen<char> ReplyPieces = Gen.Elements("MOVE: e4Nf3O-O+#*`'\".\x1b[m\n gx1".ToCharArray());

    [Fact]
    public void AnyAgentReplyParsesToALegalMoveOrNothing() =>
        Prop.ForAll(ReplyPieces.ArrayOf().Select(chars => new string(chars)).ToArbitrary(), reply =>
        {
            var game = new Chess();

            var move = Agents.ParseMove(reply, game);

            Assert.True(move is null || game.Moves().Contains(move));
        }).Check(Seeded(7));

    // Swaps the colours: ranks reversed, case flipped, side to move, castling and en passant mirrored.
    static string Mirror(string fen)
    {
        var fields = fen.Split(' ');
        var placement = string.Join('/', fields[0].Split('/').Reverse().Select(SwapCase));
        var turn = fields[1] == "w" ? "b" : "w";
        var castling = fields[2] == "-" ? "-" : string.Concat(SwapCase(fields[2]).Order());
        var enPassant = fields[3] == "-" ? "-" : $"{fields[3][0]}{(char)('1' + '8' - fields[3][1])}";
        return $"{placement} {turn} {castling} {enPassant} {fields[4]} {fields[5]}";
    }

    static string SwapCase(string text) =>
        new([.. text.Select(ch => char.IsUpper(ch) ? char.ToLowerInvariant(ch) : char.ToUpperInvariant(ch))]);
}
