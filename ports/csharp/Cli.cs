// Command line: argument parsing and the one-shot commands. The about text, the help line, the no-agent hint and the
// output of --perft, --bestmove and --agents are pinned by ports/SPEC.md; the usage text is this port's own.
using System.Diagnostics.CodeAnalysis;
using System.Globalization;

namespace GnomusChess;

internal sealed record Terminal(TextReader Input, TextWriter Output, TextWriter Error);

internal abstract record Command;
internal sealed record ShowAbout : Command;
internal sealed record ShowUsage : Command;
internal sealed record ListAgents : Command;
internal sealed record CountPerft(int Depth, Chess Position) : Command;
internal sealed record FindBestMove(int Depth, Chess Position) : Command;
internal sealed record PlayGame(string? Opponent, char? Color, int Depth) : Command;

internal sealed class Cli(Terminal terminal, AgentHost host, Random random, AgentRunner runAgent)
{
    public const string About = """
        gnomus chess - https://github.com/agentic-work/gnomuschess
          https://gnomus.ai - What do you want to make?
        """;
    public const string NoAgent = "No AI coding agent CLI found (Claude Code, Codex CLI or Gemini CLI)";
    public const string Help =
        "Moves: SAN (e4, Nf3, O-O, e8=Q) or UCI (e2e4, e7e8q). Commands: moves, undo, about, help, quit.";
    public const string Usage = """
        usage: gnomuschess [--opponent engine|auto|claude|codex|gemini] [--color w|b] [--depth 1-5]
               gnomuschess --agents
               gnomuschess --about
               gnomuschess --perft DEPTH [FEN]
               gnomuschess --bestmove DEPTH FEN
        """;
    public const int UsageExit = 2;
    // Output that could not be written (a closed pipe, a full disk), or anything else that stops the program:
    // ports/SPEC.md.
    const int FailedExit = 1;
    const int MaxPlayDepth = 5;
    // ports/SPEC.md: no search this deep can finish, and the cap keeps the recursion far inside the stack.
    const int MaxDepth = 99;

    // The boundary of the whole program: whatever escapes it, even before the streams exist, is reported the way
    // ports/SPEC.md reports a failed write.
    [SuppressMessage("Design", "CA1031", Justification = "The outermost frame: nothing above it could do better.")]
    public static int Guarded(Func<int> program, TextWriter error)
    {
        try
        {
            return program();
        }
        catch (Exception e)
        {
            return Failed(error, e);
        }
    }

    public int Run(IReadOnlyList<string> args)
    {
        Command command;
        try
        {
            command = Parse(args);
        }
        catch (FormatException e)
        {
            // A refused FEN is not a misuse of the options: ports/SPEC.md pins this one line as all of stderr.
            terminal.Error.WriteLine($"gnomuschess: {e.Message}");
            return UsageExit;
        }
        catch (ArgumentException e)
        {
            terminal.Error.WriteLine($"{e.Message}\n{Usage}");
            return UsageExit;
        }
        try
        {
            return Execute(command);
        }
        catch (IOException e)
        {
            return Failed(terminal.Error, e);
        }
    }

    static int Failed(TextWriter error, Exception e)
    {
        error.WriteLine($"gnomuschess: {e.Message.ReplaceLineEndings(" ")}");
        return FailedExit;
    }

    // Arguments are read left to right, each value checked as it is read, and reading stops at the first command.
    // The FEN of --perft and --bestmove is the rest of the command line, so it works quoted or not.
    public static Command Parse(IReadOnlyList<string> args)
    {
        string? opponent = null;
        char? color = null;
        int depth = Engine.DefaultDepth;
        for (int i = 0; i < args.Count; i++)
        {
            string Value() => i + 1 < args.Count ? args[++i] : throw new ArgumentException($"{args[i]} needs a value");
            string Rest() => string.Join(' ', args.Skip(i + 1));
            switch (args[i])
            {
                case "--agents": return new ListAgents();
                case "--about": return new ShowAbout();
                case "-h" or "--help": return new ShowUsage();
                case "--perft":
                    {
                        var perftDepth = Depth(Value());
                        var fen = Rest();
                        return new CountPerft(perftDepth, new Chess(IsBlank(fen) ? Chess.Start : fen));
                    }
                case "--bestmove":
                    {
                        var searchDepth = Depth(Value());
                        var fen = Rest();
                        return IsBlank(fen)
                            ? throw new ArgumentException("--bestmove needs a FEN")
                            : new FindBestMove(searchDepth, new Chess(fen));
                    }
                case "--opponent": opponent = Value(); break;
                case "--color": color = Color(Value()); break;
                case "--depth": depth = PlayDepth(Value()); break;
                default: throw new ArgumentException($"unknown option {args[i]}");
            }
        }
        return new PlayGame(opponent, color, depth);
    }

    // A FEN of nothing but spaces is no FEN at all (ports/SPEC.md).
    static bool IsBlank(string fen) => fen.All(ch => ch == ' ');

    // NumberStyles.None: digits only, so no sign and no surrounding spaces.
    static int? WholeNumber(string text) =>
        int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out var number) ? number : null;

    static int Depth(string text) =>
        WholeNumber(text) is int depth and >= 1 and <= MaxDepth
            ? depth
            : throw new ArgumentException($"DEPTH must be a whole number from 1 to {MaxDepth}");

    static int PlayDepth(string text) =>
        WholeNumber(text) is int depth and >= 1 and <= MaxPlayDepth
            ? depth
            : throw new ArgumentException($"--depth must be a whole number from 1 to {MaxPlayDepth}");

    static char Color(string text) => text switch
    {
        "w" => 'w',
        "b" => 'b',
        _ => throw new ArgumentException("--color must be w or b"),
    };

    int Execute(Command command)
    {
        switch (command)
        {
            case ShowAbout: terminal.Output.WriteLine(About); return 0;
            case ShowUsage: terminal.Output.WriteLine(Usage); return 0;
            case ListAgents: PrintAgents(Agents.Detect(host), terminal.Output); return 0;
            case CountPerft perft: terminal.Output.WriteLine(perft.Position.Perft(perft.Depth)); return 0;
            case FindBestMove search:
                terminal.Output.WriteLine(Engine.BestMove(search.Position, search.Depth, random)?.Uci ?? "(none)");
                return 0;
            default: return new Game(terminal, host, random, runAgent).Play((PlayGame)command);
        }
    }

    public static void PrintAgents(IReadOnlyList<AgentInfo> agents, TextWriter output)
    {
        foreach (var agent in agents)
            output.WriteLine($"{agent.Spec.Id} {agent.State}{(agent.Active ? " active" : "")} {agent.Path ?? "-"}");
        StartNotice(agents, output);
    }

    public static void StartNotice(IReadOnlyList<AgentInfo> agents, TextWriter output)
    {
        if (agents.All(agent => agent.Path is null)) output.WriteLine(NoAgent);
    }
}
