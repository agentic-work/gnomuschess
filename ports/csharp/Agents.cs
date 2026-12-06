// Detects AI coding agent CLIs (ports/SPEC.md table) and asks them for moves.
// Detection must never run a model; the prompt is passed as one argv element, never through a shell.
using System.Text.RegularExpressions;

namespace GnomusChess;

internal sealed record AgentSpec(string Id, string Name, string Binary, IReadOnlyList<string> Args,
    IReadOnlyList<string> EnvMarkers, IReadOnlyList<string> HomeMarkers, string? InsideEnv);

internal sealed record AgentInfo(AgentSpec Spec, string? Path, bool Ready, bool Active)
{
    public string State => Path is null ? "missing" : Ready ? "ready" : "installed";
}

// What one run of an agent CLI produced. A failure (timeout, refused shim, start error) is never parsed
// for a move; it is only shown to the player.
internal sealed record AgentReply(string Output, string? Failure = null)
{
    public string Detail => Failure ?? Output;
    public static AgentReply Failed(string reason) => new("", reason);
}

internal delegate AgentReply AgentRunner(AgentInfo agent, string prompt);

internal static partial class Agents
{
    public const string PromptPlaceholder = "{prompt}";
    public const string NodeCommand = "node";
    const int Attempts = 2;
    const int SnippetChars = 120;

    public static readonly IReadOnlyList<AgentSpec> Known =
    [
        new("claude", "Claude Code", "claude", ["-p", PromptPlaceholder, "--output-format", "text"],
            ["ANTHROPIC_API_KEY"], [".claude.json", ".claude"], "CLAUDECODE"),
        new("codex", "Codex CLI", "codex", ["exec", PromptPlaceholder], ["OPENAI_API_KEY"], [".codex/auth.json"], null),
        new("gemini", "Gemini CLI", "gemini", ["-p", PromptPlaceholder], ["GEMINI_API_KEY"], [".gemini"], null),
    ];

    public static IReadOnlyList<AgentInfo> Detect(AgentHost host) => Detect(host, Known);

    // Active agents (the one we run inside) sort first; order is otherwise stable.
    internal static IReadOnlyList<AgentInfo> Detect(AgentHost host, IReadOnlyList<AgentSpec> specs)
    {
        return [.. specs.Select(spec =>
        {
            var path = host.FindAgentBinary(spec.Binary);
            var signedIn = spec.EnvMarkers.Any(host.IsSet) || spec.HomeMarkers.Any(host.HomeEntryExists);
            var active = spec.InsideEnv is not null && host.IsSet(spec.InsideEnv);
            return new AgentInfo(spec, path, path is not null && signedIn, active);
        }).OrderBy(agent => agent.Active ? 0 : 1)];
    }

    public static string Prompt(Chess game, IReadOnlyList<string> sanHistory)
    {
        var legal = string.Join(", ", game.Moves().Select(game.San));
        return $"You are playing chess as {Chess.SideName(game.Turn)} in a game against a human. " +
               "Do not use any tools.\n" +
               $"Position (FEN): {game.Fen()}\n" +
               $"Moves so far: {(sanHistory.Count > 0 ? string.Join(' ', sanHistory) : "(none)")}\n" +
               $"Legal moves: {legal}\n" +
               "Reply with exactly one line: MOVE: <one move copied from the legal moves list>";
    }

    // ports/SPEC.md: CSI sequences (private and intermediate bytes included) and OSC sequences.
    [GeneratedRegex(@"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?")]
    private static partial Regex EscapeSequence();
    // C0 and C1 controls, DEL and the other Unicode White_Space characters, spelled out: .NET's \s is its own set.
    [GeneratedRegex(@"[\x00-\x1f\x7f-\x9f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]")]
    private static partial Regex SpaceOrControl();
    [GeneratedRegex(" +")] private static partial Regex Spaces();
    // After cleaning, U+0020 is the only space.
    [GeneratedRegex("MOVE: *([^ ]+)", RegexOptions.IgnoreCase)] private static partial Regex MoveLine();

    // Agent output is hostile: escape sequences go, and every other control or space character becomes a space.
    public static string CleanOutput(string text) => SpaceOrControl().Replace(EscapeSequence().Replace(text, ""), " ");

    // What the fallback line shows of an agent's output.
    public static string Snippet(string text)
    {
        var words = Spaces().Replace(CleanOutput(text), " ").Trim(' ');
        return string.Concat(words.EnumerateRunes().Take(SnippetChars));
    }

    public static Move? ParseMove(string output, Chess game)
    {
        var line = MoveLine().Match(CleanOutput(output));
        return line.Success ? game.FindMove(line.Groups[1].Value) : null;
    }

    [GeneratedRegex(@"""%~?dp0%\\([^""]+\.[cm]?js)""", RegexOptions.IgnoreCase)]
    private static partial Regex ShimTarget();

    // npm .cmd/.bat shims (Windows) run their JS target with node: cmd.exe would break the multi-line prompt and
    // read `<` `>` as redirection. Any other batch file, and a shim that cannot be read, is refused. The result
    // starts with NodeCommand for a shim; the caller resolves it to an absolute path.
    public static IReadOnlyList<string> CommandFor(string path, IReadOnlyList<string> args, Func<string, string> read)
    {
        if (!IsBatchFile(path)) return [path, .. args];
        var target = ShimTarget().Match(ReadShim(path, read));
        if (!target.Success)
        {
            var name = System.IO.Path.GetFileName(path);
            throw new NotSupportedException(
                $"{name} is a batch file gnomus chess cannot run safely; install the CLI's native binary");
        }
        var script = System.IO.Path.Combine(System.IO.Path.GetDirectoryName(path)!, target.Groups[1].Value);
        return [NodeCommand, script, .. args];
    }

    static bool IsBatchFile(string path) =>
        System.IO.Path.GetExtension(path).ToUpperInvariant() is ".CMD" or ".BAT";

    // A shim that cannot be read reads as "", which ports/SPEC.md refuses like any other batch file.
    static string ReadShim(string path, Func<string, string> read)
    {
        try
        {
            return read(path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return "";
        }
    }

    // Asks the agent (with one retry). The move is null when it never named a legal one; the reply is its last answer.
    public static (Move? Move, AgentReply LastReply) AskMove(
        AgentInfo agent, Chess game, IReadOnlyList<string> sanHistory, AgentRunner run)
    {
        var prompt = Prompt(game, sanHistory);
        var reply = new AgentReply("");
        for (int attempt = 0; attempt < Attempts; attempt++)
        {
            reply = run(agent, prompt);
            if (reply.Failure is null && ParseMove(reply.Output, game) is { } move) return (move, reply);
        }
        return (null, reply);
    }
}
