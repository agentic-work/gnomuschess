using Xunit;

namespace GnomusChess.Tests;

public class ParseTests
{
    [Theory]
    [InlineData("--about", typeof(ShowAbout))]
    [InlineData("--agents", typeof(ListAgents))]
    [InlineData("--help", typeof(ShowUsage))]
    [InlineData("-h", typeof(ShowUsage))]
    [InlineData("--about --bogus", typeof(ShowAbout))]
    [InlineData("--depth 2 --agents", typeof(ListAgents))]
    [InlineData("--about --color x", typeof(ShowAbout))]
    public void ReadingStopsAtTheFirstCommand(string args, Type command) =>
        Assert.IsType(command, Cli.Parse(args.Split(' ')));

    [Fact]
    public void PlaysWithDefaultsWhenGivenNoArguments() =>
        Assert.Equal(new PlayGame(null, null, Engine.DefaultDepth), Cli.Parse([]));

    [Theory]
    [InlineData("--opponent codex --color b --depth 5", "codex", 'b', 5)]
    [InlineData("--color w --depth 1", null, 'w', 1)]
    [InlineData("--opponent auto", "auto", null, 3)]
    public void ReadsTheGameOptions(string args, string? opponent, char? color, int depth) =>
        Assert.Equal(new PlayGame(opponent, color, depth), Cli.Parse(args.Split(' ')));

    [Fact]
    public void PerftDefaultsToTheStartPosition()
    {
        var perft = Assert.IsType<CountPerft>(Cli.Parse(["--perft", "2"]));

        Assert.Equal((2, Chess.Start), (perft.Depth, perft.Position.Fen()));
    }

    // Regression (maintainability bug 6): an unquoted FEN used to be read as its first word only.
    [Theory]
    [InlineData("--perft 1 4k3/8/8/8/8/8/8/4K3 b - - 0 1")]
    [InlineData("--bestmove 1 4k3/8/8/8/8/8/8/4K3 b - - 0 1")]
    public void TakesTheRestOfTheCommandLineAsTheFen(string args)
    {
        var command = Cli.Parse(args.Split(' '));

        var position = command is CountPerft perft ? perft.Position : Assert.IsType<FindBestMove>(command).Position;
        Assert.Equal("4k3/8/8/8/8/8/8/4K3 b - - 0 1", position.Fen());
    }

    [Theory]
    [InlineData("--about")]
    [InlineData("--depth")]
    public void ReadsAnOptionAfterDepthAsPartOfTheFen(string option) =>
        Assert.Equal(Chess.BadFen,
            Assert.Throws<FormatException>(() => Cli.Parse(["--perft", "1", option, "2"])).Message);

    [Theory]
    [InlineData("")]
    [InlineData("  ")]
    public void PerftReadsABlankFenAsTheStartPosition(string fen) =>
        Assert.Equal(Chess.Start, Assert.IsType<CountPerft>(Cli.Parse(["--perft", "1", fen])).Position.Fen());

    [Fact]
    public void AcceptsTheLargestDepth() =>
        Assert.Equal(99, Assert.IsType<CountPerft>(Cli.Parse(["--perft", "99"])).Depth);

    [Fact]
    public void AcceptsAQuotedFenToo() =>
        Assert.Equal(Positions.BackRankMate,
            Assert.IsType<FindBestMove>(Cli.Parse(["--bestmove", "3", Positions.BackRankMate])).Position.Fen());

    // Regression (maintainability bug 4): a bad --depth or --color used to be clamped or read as white.
    [Theory]
    [InlineData("--depth 0", "--depth must be a whole number from 1 to 5")]
    [InlineData("--depth 6", "--depth must be a whole number from 1 to 5")]
    [InlineData("--depth x", "--depth must be a whole number from 1 to 5")]
    [InlineData("--color black", "--color must be w or b")]
    [InlineData("--color x", "--color must be w or b")]
    [InlineData("--color x --about", "--color must be w or b")]
    [InlineData("--depth 9 --perft 1", "--depth must be a whole number from 1 to 5")]
    [InlineData("--perft 0", "DEPTH must be a whole number from 1 to 99")]
    [InlineData("--perft 100", "DEPTH must be a whole number from 1 to 99")]
    [InlineData("--perft 99999999999999999999", "DEPTH must be a whole number from 1 to 99")]
    [InlineData("--perft 2x", "DEPTH must be a whole number from 1 to 99")]
    [InlineData("--perft +2", "DEPTH must be a whole number from 1 to 99")]
    [InlineData("--bestmove -1 8/8", "DEPTH must be a whole number from 1 to 99")]
    [InlineData("--bestmove 2", "--bestmove needs a FEN")]
    [InlineData("--perft=2", "unknown option --perft=2")]
    [InlineData("--opponent", "--opponent needs a value")]
    [InlineData("--perft", "--perft needs a value")]
    [InlineData("--bogus", "unknown option --bogus")]
    public void RejectsBadArgumentsWithAReason(string args, string reason) =>
        Assert.Equal(reason, Assert.Throws<ArgumentException>(() => Cli.Parse(args.Split(' '))).Message);

    [Fact]
    public void BestMoveRefusesABlankFen() =>
        Assert.Equal("--bestmove needs a FEN",
            Assert.Throws<ArgumentException>(() => Cli.Parse(["--bestmove", "1", "  "])).Message);

    [Theory]
    [InlineData("--perft 1 8/8 w - -")]
    [InlineData("--bestmove 1 4k3/8/8/8/8/8/8/r3K3 b - - 0 1")]
    public void RejectsABadFen(string args) =>
        Assert.Equal(Chess.BadFen, Assert.Throws<FormatException>(() => Cli.Parse(args.Split(' '))).Message);
}

public class CliRunTests
{
    sealed record Result(int Exit, string Output, string Error);

    static Result Run(params string[] args) => Run(Hosts.Empty(), args);

    static Result Run(AgentHost host, params string[] args)
    {
        using var terminal = new CapturedTerminal();
        var exit = new Cli(terminal.Terminal, host, new FixedRandom(0), ScriptedAgent.Answering("").Run).Run(args);
        return new Result(exit, terminal.Output, terminal.Error);
    }

    [Fact]
    public void AboutPrintsTheSpecText()
    {
        var result = Run("--about");

        Assert.Equal(0, result.Exit);
        Assert.Equal(
            "gnomus chess - https://github.com/agentic-work/gnomuschess\n" +
            "  https://gnomus.ai - What do you want to make?\n",
            result.Output.ReplaceLineEndings("\n"));
    }

    [Fact]
    public void HelpPrintsTheUsage()
    {
        var result = Run("--help");

        Assert.Equal(0, result.Exit);
        Assert.StartsWith("usage: gnomuschess [--opponent", result.Output, StringComparison.Ordinal);
    }

    [Fact]
    public void PerftPrintsOnlyTheNodeCount()
    {
        var result = Run("--perft", "3");

        Assert.Equal((0, "8902\n"), (result.Exit, result.Output));
    }

    [Theory]
    [InlineData(Positions.BackRankMate, "a1a8\n")]
    [InlineData("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1", "(none)\n")]
    public void BestMovePrintsUciOrNone(string fen, string printed)
    {
        var result = Run("--bestmove", "2", fen);

        Assert.Equal((0, printed), (result.Exit, result.Output));
    }

    [Fact]
    public void UsageErrorsGoToStderrWithExitTwo()
    {
        var result = Run("--perft", "0");

        Assert.Equal(Cli.UsageExit, result.Exit);
        Assert.Equal("", result.Output);
        Assert.Equal("DEPTH must be a whole number from 1 to 99\n" + Cli.Usage + "\n", result.Error);
    }

    [Theory]
    [InlineData("--perft")]
    [InlineData("--bestmove")]
    public void ABadFenPrintsOnlyThePinnedLineWithExitTwo(string command)
    {
        var result = Run(command, "1", "not", "a", "fen");

        Assert.Equal((Cli.UsageExit, "", "gnomuschess: bad FEN\n"), (result.Exit, result.Output, result.Error));
    }

    [Fact]
    public void AgentsListsEveryAgentAndTheNoAgentHint()
    {
        var result = Run("--agents");

        Assert.Equal(0, result.Exit);
        Assert.Equal("claude missing -\ncodex missing -\ngemini missing -\n" + Cli.NoAgent + "\n", result.Output);
    }

    [Fact]
    public void AgentsShowsPathStateAndActivity()
    {
        using var sandbox = new Sandbox();
        var bin = sandbox.Folder("bin");
        var windows = OperatingSystem.IsWindows();
        var claude = sandbox.File(Path.Join("bin", windows ? "claude.exe" : "claude"));
        var host = Hosts.With(sandbox.Root, windows, ("PATH", bin), ("ANTHROPIC_API_KEY", "k"), ("CLAUDECODE", "1"));

        var result = Run(host, "--agents");

        Assert.Equal($"claude ready active {claude}\ncodex missing -\ngemini missing -\n", result.Output);
    }

    [Fact]
    public void WithoutAOneShotCommandItPlays()
    {
        var result = Run("--opponent", "engine");

        Assert.Equal(0, result.Exit);
        Assert.EndsWith("White to move> Bye.\n", result.Output, StringComparison.Ordinal);
    }

    [Fact]
    public void OutputThatCannotBeWrittenIsOneLineOnStderrAndExitStatusOne()
    {
        using var error = new StringWriter { NewLine = "\n" };
        using var closed = new ClosedWriter();
        using var input = new StringReader("");
        var terminal = new Terminal(input, closed, error);

        var cli = new Cli(terminal, Hosts.Empty(), new FixedRandom(0), ScriptedAgent.Answering("").Run);

        var exit = cli.Run(["--perft", "1"]);

        Assert.Equal(1, exit);
        Assert.Equal("gnomuschess: The pipe is being closed.\n", error.ToString());
    }

    // A stdout whose reader has gone away: every write fails.
    sealed class ClosedWriter : StringWriter
    {
        public override void Write(char value) => throw new IOException("The pipe is being closed.");

        public override void Write(string? value) => throw new IOException("The pipe is being closed.");
    }
}

public class StartNoticeTests
{
    static readonly List<AgentInfo> Missing = [.. Agents.Known.Select(spec => new AgentInfo(spec, null, false, false))];

    static string Notice(IReadOnlyList<AgentInfo> agents)
    {
        using var output = new StringWriter { NewLine = "\n" };
        Cli.StartNotice(agents, output);
        return output.ToString();
    }

    [Fact]
    public void ShowsTheHintWhenEveryAgentIsMissing() => Assert.Equal(Cli.NoAgent + "\n", Notice(Missing));

    [Fact]
    public void StaysQuietWhenAnyAgentIsInstalled() =>
        Assert.Equal("", Notice([Missing[0], Missing[1] with { Path = "/bin/codex" }, Missing[2]]));
}
