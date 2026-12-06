using Xunit;

namespace GnomusChess.Tests;

public class EngineTests
{
    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    public void FindsTheBackRankMateWhicheverTieIsDrawn(int depth)
    {
        foreach (var index in Enumerable.Range(0, 4))
            Assert.Equal("a1a8",
                Engine.BestMove(new Chess(Positions.BackRankMate), depth, new FixedRandom(index))?.Uci);
    }

    // Two knight moves score exactly the same; the injected random picks between them and nothing else.
    [Theory]
    [InlineData(0, "b1c3")]
    [InlineData(1, "g1f3")]
    public void BreaksExactTiesWithTheInjectedRandom(int index, string uci) =>
        Assert.Equal(uci,
            Engine.BestMove(new Chess("4k3/8/8/8/8/8/8/1N2K1N1 w - - 0 1"), 1, new FixedRandom(index))?.Uci);

    // Rh8 mates at once; other moves mate later. Only "mate = 100000 - ply" makes the sooner mate score higher.
    // Depth 3 is where a slower mate is also in sight.
    [Fact]
    public void PlaysTheFastestMateWhicheverTieIsDrawn()
    {
        foreach (var index in Enumerable.Range(0, 4))
            Assert.Equal("h1h8",
                Engine.BestMove(new Chess("k7/8/1K6/8/8/8/8/7R w - - 0 1"), 3, new FixedRandom(index))?.Uci);
    }

    // Black chooses Nxe4 here at depth 1 only with the SPEC's four plies of quiescence; with two it chooses another
    // move.
    [Fact]
    public void FollowsCapturesFourPliesIntoQuiescence()
    {
        foreach (var index in Enumerable.Range(0, 4))
        {
            var game = new Chess("rnbqkb1r/pp1ppppp/5n2/2p5/3PP3/1P6/P1P2PPP/RNBQKBNR b KQkq e3 0 3");
            Assert.Equal("f6e4", Engine.BestMove(game, 1, new FixedRandom(index))?.Uci);
        }
    }

    [Fact]
    public void ReturnsNullWhenThereIsNoLegalMove() =>
        Assert.Null(Engine.BestMove(new Chess("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"), 2, new FixedRandom(0)));

    [Fact]
    public void TakesAHangingQueen() =>
        Assert.Equal("e4d5",
            Engine.BestMove(new Chess("4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1"), 2, new FixedRandom(0))?.Uci);

    [Fact]
    public void PromotesRatherThanPushingAnotherPawn() =>
        Assert.Equal("a7a8q", Engine.BestMove(new Chess("7k/P7/8/8/8/8/7P/K7 w - - 0 1"), 1, new FixedRandom(0))?.Uci);

    // Quiescence must see the recapture: Qxd5 wins a pawn and loses the queen to ...exd5.
    [Fact]
    public void DoesNotGrabAPawnDefendedByAPawn() =>
        Assert.NotEqual("d1d5",
            Engine.BestMove(new Chess("4k3/8/4p3/3p4/8/8/8/3QK3 w - - 0 1"), 1, new FixedRandom(0))?.Uci);

    [Fact]
    public void AvoidsStalematingWhenWinning() =>
        Assert.NotEqual("f1f7",
            Engine.BestMove(new Chess("7k/8/6K1/8/8/8/8/5Q2 w - - 0 1"), 2, new FixedRandom(0))?.Uci);

    [Fact]
    public void TheStartPositionIsLevel() => Assert.Equal(0, Engine.Evaluate(new Chess()));

    [Theory]
    [InlineData("4k3/8/8/8/8/8/8/Q3K3 w - - 0 1", 1)]
    [InlineData("4k3/8/8/8/8/8/8/Q3K3 b - - 0 1", -1)]
    public void ScoresFromTheSideToMovesView(string fen, int sign) =>
        Assert.Equal(sign, Math.Sign(Engine.Evaluate(new Chess(fen))));
}
