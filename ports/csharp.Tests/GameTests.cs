using Xunit;

namespace GnomusChess.Tests;

public sealed class GameTests : IDisposable
{
    readonly Sandbox sandbox = new();

    public void Dispose() => sandbox.Dispose();

    const string StartBoard =
        "  +-----------------+\n" +
        "8 | r n b q k b n r |\n" +
        "7 | p p p p p p p p |\n" +
        "6 | . . . . . . . . |\n" +
        "5 | . . . . . . . . |\n" +
        "4 | . . . . . . . . |\n" +
        "3 | . . . . . . . . |\n" +
        "2 | P P P P P P P P |\n" +
        "1 | R N B Q K B N R |\n" +
        "  +-----------------+\n" +
        "    a b c d e f g h\n";

    static readonly AgentInfo ReadyClaude = new(Agents.Known[0], "/bin/claude", true, false);

    sealed record Session(int Exit, string Output, string Error, ScriptedAgent Agent);

    // Plays a whole session from typed lines against a host with the given agents installed.
    static Session Play(PlayGame options, string typed, ScriptedAgent? agent = null, AgentHost? host = null)
    {
        agent ??= ScriptedAgent.Answering("");
        using var terminal = new CapturedTerminal(typed);
        var exit = new Game(terminal.Terminal, host ?? Hosts.Empty(), new FixedRandom(0), agent.Run).Play(options);
        return new Session(exit, terminal.Output, terminal.Error, agent);
    }

    static Session PlayEngine(string typed) => Play(new PlayGame("engine", 'w', 1), typed);

    [Fact]
    public void GreetsDrawsTheBoardAndQuits()
    {
        var session = PlayEngine("quit\n");

        Assert.Equal(0, session.Exit);
        Assert.Equal(
            Cli.NoAgent + "\n" + Game.Banner('w', Game.EngineName) + "\n" + StartBoard + "White to move> Bye.\n",
            session.Output);
    }

    [Theory]
    [InlineData("exit\n")]
    [InlineData("")]
    public void ExitOrEndOfInputAlsoQuits(string typed) =>
        Assert.EndsWith("White to move> Bye.\n", PlayEngine(typed).Output, StringComparison.Ordinal);

    [Theory]
    [InlineData("help",
        "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.")]
    [InlineData("moves", "Nc3, Na3, Nh3, Nf3, a3, a4, b3, b4, c3, c4, d3, d4, e3, e4, f3, f4, g3, g4, h3, h4")]
    [InlineData("undo", "Nothing to undo.")]
    [InlineData("e5", "Not a legal move: e5. Type 'moves' to list them.")]
    public void AnswersCommandsWithoutMoving(string command, string answer) =>
        Assert.EndsWith($"White to move> {answer}\nWhite to move> Bye.\n", PlayEngine($"\n{command}\nquit\n").Output,
            StringComparison.Ordinal);

    [Fact]
    public void AboutPrintsTheAboutText() =>
        Assert.Contains("White to move> " + Cli.About + "\n",
            PlayEngine("about\nquit\n").Output.ReplaceLineEndings("\n"), StringComparison.Ordinal);

    [Fact]
    public void AnEmptyLineAsksAgain() =>
        Assert.EndsWith("White to move> White to move> Bye.\n", PlayEngine("\n  \nquit\n").Output,
            StringComparison.Ordinal);

    [Theory]
    [InlineData("e4")]
    [InlineData(" \te2e4\t ")]
    [InlineData("e4\r")]
    public void TheHumanMovesAndTheEngineReplies(string typed)
    {
        var output = PlayEngine($"{typed}\nquit\n").Output;

        Assert.Contains("4 | . . . . P . . . |", output, StringComparison.Ordinal);
        Assert.Contains($"{Game.EngineName} plays ", output, StringComparison.Ordinal);
    }

    // ports/SPEC.md: the whole trimmed line names the move, and only spaces and tabs are trimmed.
    [Theory]
    [InlineData("e2e4 please")]
    [InlineData("e4\0")]
    [InlineData("\u00a0e4\u00a0")]
    [InlineData("\x1b[Ae4")]
    public void ALineThatIsMoreThanAMoveIsNoMove(string typed) =>
        Assert.Contains($"White to move> Not a legal move: {typed}. Type 'moves' to list them.\n",
            PlayEngine($"{typed}\nquit\n").Output, StringComparison.Ordinal);

    [Fact]
    public void ALineFarLongerThanAnyMoveIsAnsweredAndTheGameGoesOn() =>
        Assert.EndsWith("xxx. Type 'moves' to list them.\nWhite to move> Bye.\n",
            PlayEngine(new string('x', 100_000) + "\nquit\n").Output, StringComparison.Ordinal);

    [Theory]
    [InlineData("e4\n", "e4")]
    [InlineData("e4\r\n", "e4")]
    [InlineData("e4\rNf3\n", "e4\rNf3")]
    [InlineData("\t e4 \t\n", "e4")]
    [InlineData("last", "last")]
    [InlineData("", null)]
    public void ALineEndsAtALineFeedAndLosesOnlyTheCarriageReturnOfACrlf(string typed, string? line)
    {
        using var input = new StringReader(typed);

        Assert.Equal(line, Game.ReadLine(input));
    }

    [Fact]
    public void CastlingMayBeTypedWithZeros()
    {
        var agent = ScriptedAgent.Answering("MOVE: a6", "MOVE: a5", "MOVE: a4", "MOVE: a3");

        var session = Play(new PlayGame("claude", 'w', 1), "e4\nNf3\nBc4\n0-0\nquit\n", agent, HostWithClaude());

        Assert.Contains("1 | R N B Q . R K . |", session.Output, StringComparison.Ordinal);
    }

    [Fact]
    public void UndoTakesBackTheHumansMoveAndTheReply()
    {
        var output = PlayEngine("e4\nundo\nquit\n").Output;

        Assert.EndsWith("White to move> " + StartBoard + "White to move> Bye.\n", output, StringComparison.Ordinal);
    }

    [Fact]
    public void UndoAfterTheComputersOpeningMoveTakesBackOnlyThatMove()
    {
        var agent = ScriptedAgent.Answering("MOVE: e4", "MOVE: d4");

        var output = Play(new PlayGame("claude", 'b', 1), "undo\nquit\n", agent, HostWithClaude()).Output;

        Assert.Contains("Black to move> " + StartBoard + "Claude Code is thinking...\nClaude Code plays d4\n", output,
            StringComparison.Ordinal);
    }

    [Fact]
    public void AnnouncesCheckmateAndTheWinner()
    {
        var agent = ScriptedAgent.Answering("MOVE: e5", "MOVE: Qh4#");

        var session = Play(new PlayGame("claude", 'w', 1), "f3\ng4\n", agent, HostWithClaude());

        Assert.Equal(0, session.Exit);
        Assert.EndsWith("Claude Code plays Qh4#\n" + BoardAfterFoolsMate + "Checkmate. Black wins.\n", session.Output,
            StringComparison.Ordinal);
    }

    const string BoardAfterFoolsMate =
        "  +-----------------+\n" +
        "8 | r n b . k b n r |\n" +
        "7 | p p p p . p p p |\n" +
        "6 | . . . . . . . . |\n" +
        "5 | . . . . p . . . |\n" +
        "4 | . . . . . . P q |\n" +
        "3 | . . . . . P . . |\n" +
        "2 | P P P P P . . P |\n" +
        "1 | R N B Q K B N R |\n" +
        "  +-----------------+\n" +
        "    a b c d e f g h\n";

    [Fact]
    public void EndsADrawnGameByRepetition()
    {
        var agent = ScriptedAgent.Answering("MOVE: Nf6", "MOVE: Ng8", "MOVE: Nf6", "MOVE: Ng8");

        var session = Play(new PlayGame("claude", 'w', 1), "Nf3\nNg1\nNf3\nNg1\n", agent, HostWithClaude());

        Assert.EndsWith("    a b c d e f g h\nDraw.\n", session.Output, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "Stalemate. Draw.")]
    [InlineData("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", "Checkmate. White wins.")]
    [InlineData("8/8/4k3/8/8/4K3/8/8 w - - 0 1", "Draw.")]
    public void NamesEveryWayAGameEnds(string fen, string text) =>
        Assert.Equal(text, Game.GameOverText(new Chess(fen)));

    [Fact]
    public void AskingSetsUpColourAndAnAgentNamedInTheAnswer()
    {
        var agent = ScriptedAgent.Answering("MOVE: e4");

        var session = Play(new PlayGame(null, null, 1), "B\nclaude\nquit\n", agent, HostWithClaude(active: true));

        Assert.Contains(
            "Play as (w)hite or (b)lack? [w] Opponents: engine, claude (Claude Code, active)\nOpponent? [engine] ",
            session.Output, StringComparison.Ordinal);
        Assert.Contains(Game.Banner('b', "Claude Code"), session.Output, StringComparison.Ordinal);
        Assert.Contains("Claude Code plays e4\n", session.Output, StringComparison.Ordinal);
    }

    // An agent run can cost money, so pressing Enter never picks one.
    [Fact]
    public void AnEmptyOpponentAnswerIsTheEngineEvenWithAnAgentReady() =>
        Assert.Contains(Game.Banner('w', Game.EngineName),
            Play(new PlayGame(null, null, 1), "\n\nquit\n", host: HostWithClaude()).Output, StringComparison.Ordinal);

    [Theory]
    [InlineData("black\nengine\nquit\n", 'b', Game.EngineName)]
    [InlineData("w\nengine\nquit\n", 'w', Game.EngineName)]
    [InlineData("", 'w', Game.EngineName)]
    public void AskingWithNoReadyAgentOffersTheEngine(string typed, char human, string opponent)
    {
        var output = Play(new PlayGame(null, null, 1), typed).Output;

        Assert.Contains("Opponents: engine\nOpponent? [engine] ", output, StringComparison.Ordinal);
        Assert.Contains(Game.Banner(human, opponent), output, StringComparison.Ordinal);
    }

    [Fact]
    public void AnInstalledAgentThatIsNotSignedInIsOfferedAndCanBeChosen()
    {
        var agent = ScriptedAgent.Answering("MOVE: e5");

        var output = Play(new PlayGame(null, null, 1), "w\nclaude\nquit\n", agent, HostWithClaude(signedIn: false))
            .Output;

        Assert.Contains("Opponents: engine, claude (Claude Code, signed out)\n", output, StringComparison.Ordinal);
        Assert.Contains(Game.Banner('w', "Claude Code"), output, StringComparison.Ordinal);
    }

    // ports/SPEC.md: the answer is a listed id; anything else is the engine, so a paid run is never a guess.
    [Theory]
    [InlineData("1")]
    [InlineData("nobody")]
    [InlineData("gemini")]
    [InlineData("auto")]
    [InlineData("Claude")]
    public void AnAnswerThatNamesNoListedOpponentIsTheEngine(string answer)
    {
        var session = Play(new PlayGame(null, null, 1), $"w\n{answer}\nquit\n", host: HostWithClaude());

        Assert.Equal(0, session.Exit);
        Assert.Contains(Game.Banner('w', Game.EngineName), session.Output, StringComparison.Ordinal);
    }

    [Fact]
    public void GivenOnlyAColourItStillAsksForTheOpponent()
    {
        var output = Play(new PlayGame(null, 'b', 1), "\nquit\n").Output;

        Assert.DoesNotContain("Play as", output, StringComparison.Ordinal);
        Assert.Contains("Opponent? [engine] " + Game.Banner('b', Game.EngineName), output, StringComparison.Ordinal);
    }

    [Fact]
    public void GivenOnlyAnOpponentTheHumanIsWhite() =>
        Assert.Contains(Game.Banner('w', Game.EngineName), Play(new PlayGame("auto", null, 1), "quit\n").Output,
            StringComparison.Ordinal);

    [Fact]
    public void RejectsAnUnknownOpponentAsAUsageError()
    {
        var session = Play(new PlayGame("deep-blue", 'w', 1), "");

        Assert.Equal(Cli.UsageExit, session.Exit);
        Assert.Equal("unknown opponent 'deep-blue'\n" + Cli.Usage + "\n", session.Error);
    }

    [Fact]
    public void RejectsAnEmptyOpponentInsteadOfAskingForOne()
    {
        var session = Play(new PlayGame("", 'w', 1), "\nquit\n");

        Assert.Equal(Cli.UsageExit, session.Exit);
        Assert.StartsWith("unknown opponent ''\n", session.Error, StringComparison.Ordinal);
        Assert.DoesNotContain("Opponent?", session.Output, StringComparison.Ordinal);
    }

    [Fact]
    public void RefusesAnAgentThatIsNotInstalled()
    {
        var session = Play(new PlayGame("gemini", 'w', 1), "");

        Assert.Equal(Cli.UsageExit, session.Exit);
        Assert.Equal("gemini is not installed (not found on PATH)\n", session.Error);
    }

    [Fact]
    public void AnAgentsMoveIsAnnouncedWithItsDisplayName() =>
        Assert.Equal("Claude Code is thinking...\nClaude Code plays e5\n",
            ComputerMove("4k3/4p3/8/8/8/8/8/4K3 b - - 0 1", ReadyClaude, ScriptedAgent.Answering("move: e5")));

    [Fact]
    public void TheEngineStandsInWhenTheAgentHasNoLegalMove() =>
        Assert.Equal(
            "Claude Code is thinking...\n" +
            "claude did not answer with a legal move (no idea); the engine plays instead.\n" +
            "Gnomus engine plays Ra8#\n",
            ComputerMove(Positions.BackRankMate, ReadyClaude, ScriptedAgent.Answering("\x1b[1mno\x1b[0m\n  idea")));

    [Fact]
    public void TheFallbackLineShowsAFailureAndAtMost120Characters()
    {
        var failing = new ScriptedAgent(AgentReply.Failed(new string('z', 200)));

        var output = ComputerMove(Positions.BackRankMate, ReadyClaude, failing);

        Assert.Contains($"({new string('z', 120)});", output, StringComparison.Ordinal);
    }

    [Fact]
    public void TheEngineMovesWhenThereIsNoAgent() =>
        Assert.Equal("Gnomus engine plays Ra8#\n",
            ComputerMove(Positions.BackRankMate, null, ScriptedAgent.Answering("")));

    [Fact]
    public void AComputerMoveIsPlayedAndRecorded()
    {
        var game = new Chess(Positions.BackRankMate);
        var sans = new List<string>();
        using var terminal = new CapturedTerminal();

        var engineOnly =
            new Game(terminal.Terminal, Hosts.Empty(), new FixedRandom(0), ScriptedAgent.Answering("").Run);

        engineOnly.ComputerMove(game, null, sans, 1);

        Assert.Equal(["Ra8#"], sans);
        Assert.Equal(GameStatus.Checkmate, game.Status());
    }

    static string ComputerMove(string fen, AgentInfo? agent, ScriptedAgent script)
    {
        using var terminal = new CapturedTerminal();
        var game = new Game(terminal.Terminal, Hosts.Empty(), new FixedRandom(0), script.Run);
        game.ComputerMove(new Chess(fen), agent, [], 2);
        return terminal.Output;
    }

    // A host where the claude binary is on PATH; signed in (via its API key) unless told otherwise.
    AgentHost HostWithClaude(bool signedIn = true, bool active = false)
    {
        var windows = OperatingSystem.IsWindows();
        var bin = sandbox.Folder("bin");
        sandbox.File(Path.Combine("bin", windows ? "claude.exe" : "claude"));
        List<(string, string)> variables = [("PATH", bin)];
        if (signedIn) variables.Add(("ANTHROPIC_API_KEY", "key"));
        if (active) variables.Add(("CLAUDECODE", "1"));
        return Hosts.With("", windows, [.. variables]);
    }
}
