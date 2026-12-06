using Xunit;

namespace GnomusChess.Tests;

public class PerftTests
{
    // conformance.mjs positions: the black promotion storm exercises black under-promotion.
    public static TheoryData<string, int, long> ExtraCounts =>
        new() { { "n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - - 0 1", 3, 9483 } };

    [Theory]
    [MemberData(nameof(SpecFixtures.PerftCounts), MemberType = typeof(SpecFixtures))]
    [MemberData(nameof(ExtraCounts))]
    public void PerftMatchesTheSpecNodeCount(string fen, int depth, long nodes)
    {
        var game = new Chess(fen);

        var counted = game.Perft(depth);

        Assert.Equal(nodes, counted);
        Assert.Equal(new Chess(fen).Fen(), game.Fen());
    }
}

public class FenTests
{
    [Theory]
    [MemberData(nameof(SpecFixtures.FenCases), true, MemberType = typeof(SpecFixtures))]
    public void AcceptsTheSharedAcceptCases(string reason, string fen) => Assert.True(Chess.ValidFen(fen), reason);

    [Theory]
    [MemberData(nameof(SpecFixtures.FenCases), false, MemberType = typeof(SpecFixtures))]
    public void RefusesTheSharedRefuseCases(string reason, string fen) => Assert.False(Chess.ValidFen(fen), reason);

    [Fact]
    public void AcceptsRunsOfSpacesBetweenFields() => Assert.True(Chess.ValidFen("  4k3/8/8/8/8/8/8/4K3   w  -  -  "));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void RefusesNoText(string? fen) => Assert.False(Chess.ValidFen(fen));

    [Theory]
    [InlineData("4k3/8/8/8/8/8/8/r3K3 b - - 0 1")]
    [InlineData("8/8/8/8/8/8/8/8 w - - 0 1")]
    public void ConstructorRefusesWhatValidFenRefuses(string fen)
    {
        var error = Assert.Throws<FormatException>(() => new Chess(fen));

        Assert.Equal(Chess.BadFen, error.Message);
    }

    [Theory]
    [InlineData("4k3/8/8/8/8/8/8/4K3 w - - 0 1", "4k3/8/8/8/8/8/8/4K3 w - - 0 1")]
    [InlineData("4k3/8/8/8/4P3/8/8/4K3 b Kq e3", "4k3/8/8/8/4P3/8/8/4K3 b Kq e3 0 1")]
    [InlineData("4k3/8/8/8/8/8/8/4K3 w - - 12", "4k3/8/8/8/8/8/8/4K3 w - - 12 1")]
    [InlineData("4k3/8/8/8/8/8/8/4K3 w - - 3 0", "4k3/8/8/8/8/8/8/4K3 w - - 3 1")]
    [InlineData("r3k2r/8/8/8/8/8/8/R3K2R w qkQK - 0 1", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1")]
    public void SavesTheNormalisedFen(string fen, string saved) => Assert.Equal(saved, new Chess(fen).Fen());

    [Fact]
    public void DefaultsToTheStartPosition() => Assert.Equal(Chess.Start, new Chess().Fen());

    [Fact]
    public void ExposesTheBoardBySquare()
    {
        var game = new Chess();

        Assert.Equal('R', game[Chess.Square("a1")]);
        Assert.Equal('k', game[Chess.Square("e8")]);
        Assert.Equal(Chess.Empty, game[Chess.Square("e4")]);
    }
}

public class MoveGenerationTests
{
    [Fact]
    public void CastlesBothWaysWhenTheWayIsFreeAndSafe()
    {
        var ucis = Positions.Ucis(new Chess("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1")).ToList();

        Assert.Contains("e1g1", ucis);
        Assert.Contains("e1c1", ucis);
    }

    [Theory]
    [InlineData("4k3/8/8/8/8/8/8/R3K2R w - - 0 1", "e1g1")] // no rights
    [InlineData("4k3/8/8/8/8/8/8/R3K2R w - - 0 1", "e1c1")]
    [InlineData("4k3/8/8/8/8/8/8/R3K1NR w KQ - 0 1", "e1g1")] // a piece in the way
    [InlineData("4k3/8/8/8/8/8/8/RN2K2R w KQ - 0 1", "e1c1")]
    [InlineData("4k3/8/8/8/8/8/8/4K3 w KQ - 0 1", "e1g1")] // no rook in the corner
    [InlineData("4k3/8/8/8/8/8/8/4K3 w KQ - 0 1", "e1c1")]
    [InlineData("4k3/8/8/8/8/8/5r2/R3K2R w KQ - 0 1", "e1g1")] // through an attacked square
    [InlineData("4k3/8/8/8/8/8/3r4/R3K2R w KQ - 0 1", "e1c1")]
    [InlineData("4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1", "e1g1")] // out of check
    [InlineData("4k3/8/8/8/8/8/4r3/R3K2R w KQ - 0 1", "e1c1")]
    public void NeverCastlesWithoutRightsRoomRookOrSafety(string fen, string castle) =>
        Assert.DoesNotContain(castle, Positions.Ucis(new Chess(fen)));

    [Fact]
    public void QueenSideCastlingMayPassAnAttackedB1() =>
        Assert.Contains("e1c1", Positions.Ucis(new Chess("4k3/8/8/8/8/8/1r6/R3K3 w Q - 0 1")));

    [Fact]
    public void BlackCastlesFromE8()
    {
        var ucis = Positions.Ucis(new Chess("r3k2r/8/8/8/8/8/8/4K3 b kq - 0 1")).ToList();

        Assert.Contains("e8g8", ucis);
        Assert.Contains("e8c8", ucis);
    }

    [Fact]
    public void AKingOffItsHomeSquareNeverCastles() =>
        Assert.DoesNotContain("e2g2", Positions.Ucis(new Chess("4k3/8/8/8/8/8/4K3/7R w K - 0 1")));

    [Fact]
    public void PromotesToEveryPieceOnPushAndCapture()
    {
        var pawnMoves = Positions.Ucis(new Chess("1n2k3/P7/8/8/8/8/8/4K3 w - - 0 1"))
            .Where(uci => uci.StartsWith("a7", StringComparison.Ordinal));

        Assert.Equal("a7a8b a7a8n a7a8q a7a8r a7b8b a7b8n a7b8q a7b8r", string.Join(' ', pawnMoves));
    }

    [Fact]
    public void CapturesEnPassantRightAfterTheDoublePush()
    {
        var game = Positions.Play("4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1", "d7d5");

        var enPassant = Positions.Find(game, "e5d6");
        game.Move(enPassant);

        Assert.Equal(MoveKind.Capture | MoveKind.EnPassant, enPassant.Kind);
        Assert.Equal(Chess.Empty, game[Chess.Square("d5")]);
        Assert.Equal("4k3/8/3P4/8/8/8/8/4K3 b - - 0 2", game.Fen());
    }

    [Fact]
    public void BlackPawnsMoveDownTheBoard()
    {
        var ucis = Positions.Ucis(new Chess("4k3/p7/8/8/8/8/6p1/4K2R b - - 0 1")).ToList();

        Assert.Contains("a7a5", ucis);
        Assert.Contains("g2h1q", ucis);
        Assert.Contains("g2g1n", ucis);
    }

    // The FEN check allows pawns on the back ranks; they simply have nowhere to go.
    [Theory]
    [InlineData("P3k3/8/8/8/8/8/8/4K3 w - - 0 1")]
    [InlineData("4k3/8/8/8/8/8/8/p3K3 b - - 0 1")]
    public void APawnOnItsLastRankHasNoMoves(string fen) =>
        Assert.DoesNotContain(new Chess(fen).Moves(), move => move.Piece == 'p');

    [Fact]
    public void APinnedPieceCannotLeaveTheLine() =>
        Assert.DoesNotContain("e2d4", Positions.Ucis(new Chess("4r1k1/8/8/8/8/8/4N3/4K3 w - - 0 1")));

    [Theory]
    [InlineData("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "a1a2", "4k3/8/8/8/8/8/R7/4K2R b K - 1 1")]
    [InlineData("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "e1e2", "4k3/8/8/8/8/8/4K3/R6R b - - 1 1")]
    [InlineData("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "a1a8", "R3k2r/8/8/8/8/8/8/4K2R b Kk - 0 1")]
    [InlineData("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 4 9", "h8h1", "r3k3/8/8/8/8/8/8/R3K2r w Qq - 0 10")]
    [InlineData("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1", "r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1")]
    [InlineData("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "e8c8", "2kr3r/8/8/8/8/8/8/R3K2R w KQ - 1 2")]
    public void MovesUpdateCastlingRightsAndCounters(string fen, string uci, string after) =>
        Assert.Equal(after, Positions.Play(fen, uci).Fen());

    [Fact]
    public void UnmakeRestoresEveryKindOfMove()
    {
        var game = new Chess("r3k2r/1P6/8/3pP3/8/8/8/R3K2R w KQkq d6 0 1");
        var before = game.Fen();

        foreach (var move in game.Moves())
        {
            game.Make(move);
            game.Unmake();
        }

        Assert.Equal(before, game.Fen());
    }

    [Fact]
    public void AttackedSeesEveryPieceKind()
    {
        var game = new Chess("4k3/8/8/3p4/8/1n6/8/q3K2b w - - 0 1");

        Assert.True(game.Attacked(Chess.Square("e4"), 'b'));   // pawn d5
        Assert.True(game.Attacked(Chess.Square("d2"), 'b'));   // knight b3
        Assert.True(game.Attacked(Chess.Square("c1"), 'b'));   // queen a1 along the rank
        Assert.True(game.Attacked(Chess.Square("f3"), 'b'));   // bishop h1 along the diagonal
        Assert.True(game.Attacked(Chess.Square("d7"), 'b'));   // king e8
        Assert.False(game.Attacked(Chess.Square("h5"), 'b'));
        Assert.True(game.Attacked(Chess.Square("d2"), 'w'));   // king e1
    }
}

public class SanTests
{
    [Theory]
    [InlineData(Chess.Start, "g1f3", "Nf3")]
    [InlineData(Chess.Start, "e2e4", "e4")]
    [InlineData("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1", "O-O")]
    [InlineData("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1", "O-O-O")]
    [InlineData("4k3/8/8/8/8/8/4K3/R6R w - - 0 1", "a1d1", "Rad1")]
    [InlineData("4k3/8/8/R7/8/8/4K3/R7 w - - 0 1", "a1a3", "R1a3")]
    [InlineData("4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1", "a1b2", "Qa1b2")]
    [InlineData("4k3/8/8/8/8/8/3p4/K3Q3 b - - 0 1", "d2e1q", "dxe1=Q+")]
    [InlineData("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", "a7a8q", "a8=Q+")]
    [InlineData("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1", "e4d5", "exd5")]
    [InlineData("4k3/8/8/3n4/8/2N5/8/4K3 w - - 0 1", "c3d5", "Nxd5")]
    [InlineData(Positions.BackRankMate, "a1a8", "Ra8#")]
    public void WritesStandardAlgebraicNotation(string fen, string uci, string san)
    {
        var game = new Chess(fen);

        Assert.Equal(san, game.San(Positions.Find(game, uci)));
    }
}

public class FindMoveTests
{
    [Theory]
    [InlineData("Nf3", "g1f3")]
    [InlineData("g1f3", "g1f3")]
    [InlineData("G1F3", "g1f3")]
    [InlineData("**Nf3**", "g1f3")]
    [InlineData("`e4`.", "e2e4")]
    [InlineData("\"e4\"", "e2e4")]
    [InlineData("'e4'", "e2e4")]
    [InlineData("e4+", "e2e4")]
    public void FindsTheLegalMoveNamedInSanOrUci(string text, string uci) =>
        Assert.Equal(uci, new Chess().FindMove(text)?.Uci);

    [Theory]
    [InlineData("")]
    [InlineData("**")]
    [InlineData("e5")]
    [InlineData("Ke9")]
    [InlineData("nf3")]
    public void ReturnsNullForAnythingElse(string text) => Assert.Null(new Chess().FindMove(text));

    [Fact]
    public void CheckMarksAreOptional() =>
        Assert.Equal("a1a8", new Chess("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1").FindMove("Ra8")?.Uci);
}

public class StatusTests
{
    [Theory]
    [InlineData(Chess.Start, "Playing")]
    [InlineData("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "Stalemate")]
    [InlineData("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", "Checkmate")]
    [InlineData("8/8/4k3/8/8/4K3/8/8 w - - 0 1", "Draw")]
    [InlineData("8/8/4k3/8/8/4K3/8/6N1 w - - 0 1", "Draw")]
    [InlineData("8/8/4k3/8/8/4K3/8/5b2 w - - 0 1", "Draw")]
    [InlineData("8/8/4k3/8/8/4K3/8/5bb1 w - - 0 1", "Playing")]
    [InlineData("8/8/4k3/8/8/4K3/8/6R1 w - - 0 1", "Playing")]
    [InlineData("8/8/4k3/8/8/4K3/8/6R1 w - - 99 80", "Playing")]
    [InlineData("8/8/4k3/8/8/4K3/8/6R1 w - - 100 80", "Draw")]
    public void ReportsTheGameStatus(string fen, string status) =>
        Assert.Equal(Enum.Parse<GameStatus>(status), new Chess(fen).Status());

    [Fact]
    public void FoolsMateIsCheckmate() =>
        Assert.Equal(GameStatus.Checkmate, Positions.Play(Chess.Start, "f2f3", "e7e5", "g2g4", "d8h4").Status());

    [Fact]
    public void ThreefoldRepetitionIsADrawOnlyOnTheThirdOccurrence()
    {
        var game = Positions.Play(Chess.Start, "g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1");
        Assert.Equal(GameStatus.Playing, game.Status());

        game.Move(Positions.Find(game, "f6g8"));

        Assert.Equal(GameStatus.Draw, game.Status());
    }

    [Fact]
    public void UndoForgetsTheRepetitionKey()
    {
        var game = Positions.Play(Chess.Start, "g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8");

        game.Undo();

        Assert.Equal(GameStatus.Playing, game.Status());
        Assert.Equal(7, game.Ply);
    }
}
