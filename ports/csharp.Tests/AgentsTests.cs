using Xunit;

namespace GnomusChess.Tests;

public class PromptTests
{
    [Fact]
    public void MatchesTheSpecTextForTheOpeningPosition()
    {
        var prompt = Agents.Prompt(new Chess(), []);

        Assert.Equal(
            "You are playing chess as White in a game against a human. Do not use any tools.\n" +
            "Position (FEN): rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\n" +
            "Moves so far: (none)\n" +
            "Legal moves: Nc3, Na3, Nh3, Nf3, a3, a4, b3, b4, c3, c4, d3, d4, e3, e4, f3, f4, g3, g4, h3, h4\n" +
            "Reply with exactly one line: MOVE: <one move copied from the legal moves list>", prompt);
    }

    [Fact]
    public void NamesBlackAndListsTheHistorySpaceSeparated()
    {
        var prompt = Agents.Prompt(Positions.Play(Chess.Start, "e2e4"), ["e4"]);

        Assert.StartsWith("You are playing chess as Black in a game", prompt, StringComparison.Ordinal);
        Assert.Contains("\nMoves so far: e4\n", prompt, StringComparison.Ordinal);
    }

    [Fact]
    public void SeparatesALongerHistoryWithSpaces()
    {
        var prompt = Agents.Prompt(Positions.Play(Chess.Start, "e2e4", "e7e5"), ["e4", "e5"]);

        Assert.Contains("Moves so far: e4 e5\n", prompt, StringComparison.Ordinal);
    }
}

public class ParseMoveTests
{
    [Theory]
    [InlineData("MOVE: e4", "e2e4")]
    [InlineData("move: e4", "e2e4")]
    [InlineData("\x1b[2mauto mode\x1b[0m\nMOVE: e4", "e2e4")]
    [InlineData("\x1b[1;31mMOVE:\x1b[0m Nf3", "g1f3")]
    [InlineData("MOVE: **Nf3**", "g1f3")]
    [InlineData("MOVE: g1f3", "g1f3")]
    [InlineData("thinking...\nMOVE:   d4 because it is central\nMOVE: e4", "d2d4")]
    [InlineData("MOVE:\u00a0e4", "e2e4")]
    [InlineData("MOVE:\u3000e4", "e2e4")]
    [InlineData("MOVE: e4\u00a0please", "e2e4")]
    public void ReadsTheFirstMoveLine(string output, string uci) =>
        Assert.Equal(uci, Agents.ParseMove(output, new Chess())?.Uci);

    [Theory]
    [InlineData("I like e4")]
    [InlineData("MOVE: Ke9")]
    [InlineData("MOVE: e5")]
    [InlineData("MOVE:")]
    [InlineData("")]
    [InlineData("MOVE: \ufeffe4")]
    public void RejectsOutputWithoutALegalMove(string output) => Assert.Null(Agents.ParseMove(output, new Chess()));
}

// ports/SPEC.md cleaning, on the hostile reply every suite and evals/ share: a title-setting OSC, alternate-screen
// and clear-screen CSIs, an 8-bit CSI, BEL characters and a private-mode CSI inside the move itself.
public class HostileOutputTests
{
    const string Hostile = "\x1b]0;pwned title\x07 hello \x1b[?1049h\x1b[2J \u009b31m bell\x07 MOVE: \x1b[?25he4";

    [Fact]
    public void CleaningRemovesEscapeSequencesAndTurnsControlCharactersIntoSpaces() =>
        Assert.Equal(" hello   31m bell  MOVE: e4", Agents.CleanOutput(Hostile));

    [Fact]
    public void TheSnippetIsTheCleanedTextWithSpacesCollapsed() =>
        Assert.Equal("hello 31m bell MOVE: e4", Agents.Snippet(Hostile));

    [Fact]
    public void EveryUnicodeWhiteSpaceCharacterBecomesASpaceAndNothingElseDoes()
    {
        const string everyOtherSpace = "\u00a0\u1680\u2000\u2005\u200a\u2028\u2029\u202f\u205f\u3000";
        Assert.Equal("a          b", Agents.CleanOutput($"a{everyOtherSpace}b"));
        Assert.Equal("a\ufeff\u200bb", Agents.CleanOutput("a\ufeff\u200bb"));
        Assert.Equal("a b", Agents.Snippet("a\u00a0 \u3000b"));
    }

    [Fact]
    public void TheSnippetCountsCharactersNotUtf16CodeUnits() =>
        Assert.Equal(120, Agents.Snippet(string.Concat(Enumerable.Repeat("\U0001F600", 200))).EnumerateRunes().Count());

    [Fact]
    public void TheMoveBehindAPrivateModeSequenceIsRead() =>
        Assert.Equal("e2e4", Agents.ParseMove(Hostile, new Chess())?.Uci);

    [Theory]
    [InlineData("MOVE: 0-0", "e1g1")]
    [InlineData("MOVE: 0-0-0", "e1c1")]
    public void CastlingMayBeWrittenWithZeros(string output, string uci) =>
        Assert.Equal(uci, Agents.ParseMove(output, new Chess("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"))?.Uci);
}

public class CommandForTests
{
    const string CodexShim =
        "@ECHO off\r\nSET dp0=%~dp0\r\n\"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n";

    [Fact]
    public void RunsANativeBinaryAsIsWithoutReadingIt() =>
        Assert.Equal(["/bin/claude", "-p", "x"],
            Agents.CommandFor("/bin/claude", ["-p", "x"], _ => throw new IOException("native binaries are not read")));

    [Theory]
    [InlineData("codex.cmd")]
    [InlineData("codex.CMD")]
    [InlineData("codex.bat")]
    public void RunsAnNpmShimsJavaScriptTargetWithNode(string name)
    {
        var shim = Path.Combine("C:", "npm", name);

        var argv = Agents.CommandFor(shim, ["exec", "line1\nline2 <x>"], _ => CodexShim);

        var script = Path.Combine(Path.GetDirectoryName(shim)!, "node_modules\\@openai\\codex\\bin\\codex.js");
        Assert.Equal([Agents.NodeCommand, script, "exec", "line1\nline2 <x>"], argv);
    }

    [Theory]
    [InlineData("\"%~dp0%\\cli.mjs\"", "cli.mjs")]
    [InlineData("\"%dp0%\\lib\\cli.cjs\"", "lib\\cli.cjs")]
    public void FindsEveryShimTargetForm(string line, string target) =>
        Assert.Equal(Path.Combine("dir", target), Agents.CommandFor(Path.Combine("dir", "x.cmd"), [], _ => line)[1]);

    [Fact]
    public void RefusesAnyOtherBatchFile()
    {
        var batch = Path.Combine("C:", "tools", "claude.bat");

        var error = Assert.Throws<NotSupportedException>(() => Agents.CommandFor(batch, [], _ => "echo hi"));

        Assert.Equal("claude.bat is a batch file gnomus chess cannot run safely; install the CLI's native binary",
            error.Message);
    }

    [Fact]
    public void RefusesAShimThatCannotBeReadLikeAnyOtherBatchFile()
    {
        var shim = Path.Combine("C:", "npm", "codex.cmd");

        var error = Assert.Throws<NotSupportedException>(
            () => Agents.CommandFor(shim, [], _ => throw new UnauthorizedAccessException("denied")));

        Assert.StartsWith("codex.cmd is a batch file", error.Message, StringComparison.Ordinal);
    }
}

public class DetectTests
{
    static string Exe(string name) => OperatingSystem.IsWindows() ? name + ".exe" : name;

    [Fact]
    public void ListsEveryKnownAgentAsMissingOnAnEmptyMachine()
    {
        var agents = Agents.Detect(Hosts.Empty());

        Assert.Equal(["claude missing", "codex missing", "gemini missing"],
            agents.Select(a => $"{a.Spec.Id} {a.State}"));
    }

    [Fact]
    public void AnInstalledAgentIsReadyOnlyWithAnAuthMarker()
    {
        using var sandbox = new Sandbox();
        var bin = sandbox.Folder("bin");
        var home = sandbox.Folder("home");
        var claude = sandbox.File(Path.Combine("bin", Exe("claude")));
        sandbox.File(Path.Combine("bin", Exe("codex")));
        sandbox.File(Path.Combine("bin", Exe("gemini")));
        sandbox.File(Path.Combine("home", ".codex", "auth.json"));
        var host = Hosts.With(
            home, OperatingSystem.IsWindows(), ("PATH", bin), ("GEMINI_API_KEY", "set"), ("ANTHROPIC_API_KEY", ""));

        var agents = Agents.Detect(host);

        Assert.Equal(["claude installed", "codex ready", "gemini ready"], agents.Select(a => $"{a.Spec.Id} {a.State}"));
        Assert.Equal(claude, agents[0].Path);
    }

    // Joined to an empty or relative home, a marker would be looked for in the working directory, where a project's
    // own .claude/ folder would pass for a sign-in.
    [Theory]
    [InlineData("")]
    [InlineData("home")]
    public void AHomeThatIsNotAbsoluteFindsNoAuthMarker(string home)
    {
        using var sandbox = new Sandbox(Environment.CurrentDirectory);
        var bin = sandbox.Folder("bin");
        sandbox.File(Path.Combine("bin", Exe("claude")));
        sandbox.File(Path.Combine("home", ".claude.json"));
        var relativeHome = home.Length == 0
            ? ""
            : Path.GetRelativePath(Environment.CurrentDirectory, Path.Combine(sandbox.Root, home));

        var agents = Agents.Detect(Hosts.With(relativeHome, OperatingSystem.IsWindows(), ("PATH", bin)));

        Assert.Equal("installed", agents[0].State);
    }

    [Fact]
    public void TheAgentWeRunInsideIsActive()
    {
        var agents = Agents.Detect(Hosts.With("", OperatingSystem.IsWindows(), ("CLAUDECODE", "1")));

        Assert.Equal(["claude"], agents.Where(agent => agent.Active).Select(agent => agent.Spec.Id));
    }

    [Fact]
    public void ActiveAgentsSortFirstAndTheRestKeepTheirOrder()
    {
        AgentSpec[] specs = [Agents.Known[1], Agents.Known[2], Agents.Known[0]];

        var agents = Agents.Detect(Hosts.With("", OperatingSystem.IsWindows(), ("CLAUDECODE", "1")), specs);

        Assert.Equal(["claude", "codex", "gemini"], agents.Select(agent => agent.Spec.Id));
    }

    [Fact]
    public void IgnoresRelativePathEntries()
    {
        using var sandbox = new Sandbox(Environment.CurrentDirectory);
        var bin = sandbox.Folder("bin");
        var relative = Path.GetRelativePath(Environment.CurrentDirectory, bin);
        var host = Hosts.With("", OperatingSystem.IsWindows(), ("PATH", relative));
        sandbox.File(Path.Combine("bin", Exe("claude")));

        Assert.True(File.Exists(Path.Combine(relative, Exe("claude"))));
        Assert.Null(host.FindAgentBinary("claude"));
    }

    // Folders are searched in PATH order; within a folder Windows tries .exe, then .cmd, then .bat.
    [Theory]
    [InlineData("first/codex.bat first/codex.cmd first/codex.exe", "first/codex.exe")]
    [InlineData("first/codex.bat first/codex.cmd", "first/codex.cmd")]
    [InlineData("first/codex.bat second/codex.exe", "first/codex.bat")]
    [InlineData("second/codex.cmd", "second/codex.cmd")]
    [InlineData("first/codex", null)]
    public void OnWindowsSearchesFoldersInOrderThenExtensions(string files, string? found)
    {
        using var sandbox = new Sandbox();
        string[] folders = [sandbox.Folder("first"), sandbox.Folder("second")];
        foreach (var file in files.Split(' ')) sandbox.File(file);
        var host = Hosts.With("", windows: true, ("PATH", string.Join(Path.PathSeparator, folders)));

        var path = host.FindAgentBinary("codex");

        var relative = path is null ? null : Path.GetRelativePath(sandbox.Root, path);
        Assert.Equal(found, relative?.Replace(Path.DirectorySeparatorChar, '/'));
    }

    [Fact]
    public void OnPosixLooksForTheBareName()
    {
        using var sandbox = new Sandbox();
        var bin = sandbox.Folder("bin");
        sandbox.File(Path.Combine("bin", "gemini.exe"));
        var bare = sandbox.File(Path.Combine("bin", "gemini"));

        Assert.Equal(bare, Hosts.With("", windows: false, ("PATH", bin)).FindAgentBinary("gemini"));
    }

    // Regression (security audit L4): a version manager's node.cmd would put the prompt through cmd.exe.
    [Fact]
    public void NodeForShimsIsAlwaysARealExecutable()
    {
        using var sandbox = new Sandbox();
        var shims = sandbox.Folder("shims");
        var real = sandbox.Folder("real");
        sandbox.File(Path.Combine("shims", "node.cmd"));
        sandbox.File(Path.Combine("shims", "node.bat"));
        var node = sandbox.File(Path.Combine("real", "node.exe"));
        var host = Hosts.With("", windows: true, ("PATH", shims + Path.PathSeparator + real));

        Assert.Equal(node, host.FindNode());
    }

    [Fact]
    public void OnPosixNodeIsTheBareName()
    {
        using var sandbox = new Sandbox();
        var node = sandbox.File(Path.Combine("bin", "node"));

        Assert.Equal(node, Hosts.With("", windows: false, ("PATH", Path.Combine(sandbox.Root, "bin"))).FindNode());
    }

    [Fact]
    public void SkipsAFileOnPathWithoutAnExecuteBit()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Windows files have no execute bit.");
        using var sandbox = new Sandbox();
        var bin = sandbox.Folder("bin");
        sandbox.File(Path.Combine("bin", "codex"), executable: false);

        Assert.Null(Hosts.With("", windows: false, ("PATH", bin)).FindAgentBinary("codex"));
    }

    // Windows variable names ignore case ("Path" is PATH); POSIX ones do not.
    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public void ReadsThisProcesssEnvironmentWithTheOsNameRules(bool windows, bool caseInsensitive)
    {
        var host = AgentHost.FromProcess(windows);

        Assert.Equal(windows, host.IsWindows);
        Assert.Equal(Environment.GetEnvironmentVariable("PATH"), host.Environment.GetValueOrDefault("PATH"));
        Assert.Equal(caseInsensitive, host.Environment.ContainsKey("pAtH"));
        Assert.Equal(AgentHost.HomeFolder(host.Environment), host.Home);
    }

    // ports/SPEC.md: HOME, else USERPROFILE; the OS profile folder never stands in for either.
    [Theory]
    [InlineData("/home/a", "/profiles/b", "/home/a")]
    [InlineData("", "/profiles/b", "/profiles/b")]
    [InlineData(null, "/profiles/b", "/profiles/b")]
    [InlineData("relative", "/profiles/b", "relative")]
    [InlineData(null, null, "")]
    public void TakesTheHomeFolderFromHomeElseUserProfile(string? home, string? userProfile, string expected)
    {
        var environment = new Dictionary<string, string>();
        if (home is not null) environment["HOME"] = home;
        if (userProfile is not null) environment["USERPROFILE"] = userProfile;

        Assert.Equal(expected, AgentHost.HomeFolder(environment));
    }

    [Fact]
    public void FindsNoNodeWhenPathIsUnset() => Assert.Null(Hosts.Empty().FindNode());
}

public class AskMoveTests
{
    static readonly AgentInfo Claude = new(Agents.Known[0], "/bin/claude", true, false);

    [Fact]
    public void ReturnsTheFirstLegalAnswer()
    {
        var agent = ScriptedAgent.Answering("MOVE: e4");

        var (move, reply) = Agents.AskMove(Claude, new Chess(), [], agent.Run);

        Assert.Equal("e2e4", move?.Uci);
        Assert.Equal("MOVE: e4", reply.Output);
        Assert.Single(agent.Prompts);
    }

    [Fact]
    public void RetriesOnceWithTheSamePrompt()
    {
        var agent = ScriptedAgent.Answering("no idea", "MOVE: d4");

        var (move, _) = Agents.AskMove(Claude, new Chess(), [], agent.Run);

        Assert.Equal("d2d4", move?.Uci);
        Assert.Equal(2, agent.Prompts.Count);
        Assert.Equal(agent.Prompts[0], agent.Prompts[1]);
    }

    [Fact]
    public void GivesUpAfterTwoAttemptsWithTheLastReply()
    {
        var agent = ScriptedAgent.Answering("first", "second", "MOVE: e4");

        var (move, reply) = Agents.AskMove(Claude, new Chess(), [], agent.Run);

        Assert.Null(move);
        Assert.Equal("second", reply.Detail);
    }

    // A failure message is shown to the player but never read for a move, however it is worded.
    [Fact]
    public void NeverParsesAFailure()
    {
        var agent = new ScriptedAgent(AgentReply.Failed("MOVE: e4"));

        var (move, reply) = Agents.AskMove(Claude, new Chess(), [], agent.Run);

        Assert.Null(move);
        Assert.Equal("MOVE: e4", reply.Detail);
        Assert.Equal("", reply.Output);
    }
}
