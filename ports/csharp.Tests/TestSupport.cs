namespace GnomusChess.Tests;

internal static class Positions
{
    public const string BackRankMate = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";

    public static Chess Play(string fen, params string[] ucis)
    {
        var game = new Chess(fen);
        foreach (var uci in ucis) game.Move(game.Moves().Single(move => move.Uci == uci));
        return game;
    }

    public static Move Find(Chess game, string uci) => game.Moves().Single(move => move.Uci == uci);

    public static IEnumerable<string> Ucis(Chess game) =>
        game.Moves().Select(move => move.Uci).Order(StringComparer.Ordinal);
}

// A Random whose Next(n) always returns index modulo n, so tie-breaking is fully determined by the test.
internal sealed class FixedRandom(int index) : Random
{
    public override int Next(int maxValue) => index % maxValue;
}

// Collects what the program writes, with "\n" line endings on every OS.
internal sealed class CapturedTerminal : IDisposable
{
    readonly StringWriter output = new() { NewLine = "\n" };
    readonly StringWriter error = new() { NewLine = "\n" };

    readonly StringReader reader;

    public CapturedTerminal(string input = "")
    {
        reader = new StringReader(input);
        Terminal = new Terminal(reader, output, error);
    }

    public Terminal Terminal { get; }
    public string Output => output.ToString();
    public string Error => error.ToString();

    public void Dispose()
    {
        output.Dispose();
        error.Dispose();
        reader.Dispose();
    }
}

// An agent runner that answers from a script and records every prompt; it never starts a process.
internal sealed class ScriptedAgent(params AgentReply[] replies)
{
    int next;

    public List<string> Prompts { get; } = [];

    public static ScriptedAgent Answering(params string[] outputs) =>
        new([.. outputs.Select(output => new AgentReply(output))]);

    public AgentReply Run(AgentInfo _, string prompt)
    {
        Prompts.Add(prompt);
        return replies[Math.Min(next++, replies.Length - 1)];
    }
}

// A scratch folder that stands in for PATH directories and HOME; removed when disposed.
internal sealed class Sandbox : IDisposable
{
    public Sandbox() => Root = Directory.CreateTempSubdirectory("gnomus-test-").FullName;

    // A sandbox inside parent. Tests that need a path relative to the working directory make it there: Windows
    // cannot express a path on another drive relative to the working directory (CI keeps TEMP on C: and the
    // checkout on D:), and GetRelativePath then returns it absolute.
    public Sandbox(string parent) =>
        Root = Directory.CreateDirectory(Path.Join(parent, "gnomus-test-" + Guid.NewGuid().ToString("N"))).FullName;

    public string Root { get; }

    public string Folder(string name) => Directory.CreateDirectory(Path.Join(Root, name)).FullName;

    // Writes a file at a path relative to the sandbox, executable (where the OS has an execute bit) unless told not
    // to be.
    public string File(string relativePath, string content = "", bool executable = true)
    {
        var path = Path.Join(Root, relativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        System.IO.File.WriteAllText(path, content);
        if (!OperatingSystem.IsWindows())
        {
            var readWrite = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            System.IO.File.SetUnixFileMode(path, executable ? readWrite | UnixFileMode.UserExecute : readWrite);
        }
        return path;
    }

    public void Dispose() => Directory.Delete(Root, recursive: true);
}

internal static class Hosts
{
    public static AgentHost With(string home, bool windows, params (string Name, string Value)[] variables) =>
        new(variables.ToDictionary(v => v.Name, v => v.Value), home, windows);

    public static AgentHost Empty(string home = "") => With(home, OperatingSystem.IsWindows());

    // The real environment with some variables replaced, for runs that start a real process.
    public static AgentHost CurrentWith(bool windows, params (string Name, string Value)[] variables)
    {
        var current = AgentHost.Current();
        var environment = new Dictionary<string, string>(current.Environment, StringComparer.OrdinalIgnoreCase);
        foreach (var (name, value) in variables) environment[name] = value;
        return current with { Environment = environment, IsWindows = windows };
    }

    // The node that runs the fake agent scripts; the process tests need Node.js on PATH, as the web app does.
    public static string Node { get; } = AgentHost.Current().FindNode()
        ?? throw new InvalidOperationException("Node.js must be on PATH to run the agent process tests");
}
