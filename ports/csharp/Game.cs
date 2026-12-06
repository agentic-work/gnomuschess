// The interactive game loop. The lines ports/SPEC.md pins (the banner's end, "<who> plays <SAN>", the fallback
// note) keep its wording exactly; prompts and the board frame are this port's own.
using System.Text;

namespace GnomusChess;

internal sealed class Game(Terminal terminal, AgentHost host, Random random, AgentRunner runAgent)
{
    public const string EngineName = "Gnomus engine";
    const string AutoOpponent = "auto";
    const string EngineOpponent = "engine";
    const int EndOfInput = -1;  // TextReader.Read

    enum HumanTurn { Moved, Stayed, Quit }

    TextWriter Output => terminal.Output;

    public static string Banner(char human, string opponentName) =>
        $"You are {Chess.SideName(human)} against {opponentName}. " +
        "Type a move (e4, Nf3, e7e8q), 'moves', 'undo', 'help' or 'quit'. Type 'about' for more.";

    public int Play(PlayGame options)
    {
        var agents = Agents.Detect(host);
        Cli.StartNotice(agents, Output);
        // ports/SPEC.md: the colour is asked for only when neither it nor the opponent was given.
        var human = options.Color ?? (options.Opponent is null ? AskColour() : 'w');
        var (agent, exitCode) = ResolveOpponent(options.Opponent ?? AskOpponent(agents), agents);
        if (exitCode is { } code) return code;
        Output.WriteLine(Banner(human, agent?.Spec.Name ?? EngineName));

        var game = new Chess();
        var sans = new List<string>();
        PrintBoard(game);
        while (game.Status() == GameStatus.Playing)
        {
            if (game.Turn == human)
            {
                var turn = PlayHumanTurn(game, sans, human);
                if (turn == HumanTurn.Quit) { Output.WriteLine("Bye."); return 0; }
                if (turn == HumanTurn.Stayed) continue;
            }
            else
            {
                ComputerMove(game, agent, sans, options.Depth);
            }
            PrintBoard(game);
        }
        Output.WriteLine(GameOverText(game));
        return 0;
    }

    string? Ask(string question)
    {
        Output.Write(question);
        return ReadLine(terminal.Input);
    }

    // One line of human input (ports/SPEC.md): up to a line feed, without the carriage return of a CRLF, trimmed of
    // spaces and tabs only; null at the end of input. TextReader.ReadLine would also end a line at a lone carriage
    // return, and string.Trim would take Unicode spaces too.
    internal static string? ReadLine(TextReader input)
    {
        var line = new StringBuilder();
        int next;
        while ((next = input.Read()) is not (EndOfInput or '\n')) line.Append((char)next);
        if (next == EndOfInput && line.Length == 0) return null;
        if (line.Length > 0 && line[^1] == '\r') line.Length--;
        return line.ToString().Trim(' ', '\t');
    }

    // An answer that starts with b or B is Black; anything else, the end of input included, is White.
    char AskColour() => Ask("Play as (w)hite or (b)lack? [w] ") is ['b' or 'B', ..] ? 'b' : 'w';

    // Lists the engine and every installed agent by id. An agent run can cost money, so an answer that names none of
    // them, the empty one and the end of input included, is the engine (ports/SPEC.md).
    string AskOpponent(IReadOnlyList<AgentInfo> agents)
    {
        var installed = agents.Where(agent => agent.Path is not null).ToList();
        Output.WriteLine("Opponents: " + EngineOpponent + string.Concat(installed.Select(Offer)));
        var answer = Ask($"Opponent? [{EngineOpponent}] ");
        return installed.Any(agent => agent.Spec.Id == answer) ? answer! : EngineOpponent;
    }

    static string Offer(AgentInfo agent) =>
        $", {agent.Spec.Id} ({agent.Spec.Name}{(agent.Ready ? "" : ", signed out")}{(agent.Active ? ", active" : "")})";

    // The agent to play (null: the engine), or the exit code when the requested one cannot play.
    (AgentInfo? Agent, int? ExitCode) ResolveOpponent(string opponent, IReadOnlyList<AgentInfo> agents)
    {
        if (opponent == AutoOpponent) return (agents.FirstOrDefault(agent => agent.Ready), null);
        if (opponent == EngineOpponent) return (null, null);
        var agent = agents.FirstOrDefault(candidate => candidate.Spec.Id == opponent);
        if (agent is null)
        {
            terminal.Error.WriteLine($"unknown opponent '{opponent}'\n{Cli.Usage}");
            return (null, Cli.UsageExit);
        }
        if (agent.Path is null)
        {
            terminal.Error.WriteLine($"{opponent} is not installed (not found on PATH)");
            return (null, Cli.UsageExit);
        }
        return (agent, null);
    }

    HumanTurn PlayHumanTurn(Chess game, List<string> sans, char human)
    {
        var line = Ask($"{Chess.SideName(human)} to move> ");
        switch (line)
        {
            case null or "quit" or "exit": return HumanTurn.Quit;
            case "": return HumanTurn.Stayed;
            case "help": Output.WriteLine(Cli.Help); return HumanTurn.Stayed;
            case "about": Output.WriteLine(Cli.About); return HumanTurn.Stayed;
            case "moves": Output.WriteLine(string.Join(", ", game.Moves().Select(game.San))); return HumanTurn.Stayed;
            case "undo": UndoTurn(game, sans); return HumanTurn.Stayed;
        }
        // The whole line names the move (ports/SPEC.md): "e4 please" is no move.
        if (game.FindMove(line) is not { } move)
        {
            Output.WriteLine($"Not a legal move: {line}. Type 'moves' to list them.");
            return HumanTurn.Stayed;
        }
        sans.Add(game.San(move));
        game.Move(move);
        return HumanTurn.Moved;
    }

    // Takes back the last full turn. It is the human's turn, so the last move was the computer's; the human's
    // move before it goes too, unless the computer opened the game.
    void UndoTurn(Chess game, List<string> sans)
    {
        if (game.Ply == 0)
        {
            Output.WriteLine("Nothing to undo.");
            return;
        }
        TakeBack(game, sans);
        if (game.Ply > 0) TakeBack(game, sans);
        PrintBoard(game);
    }

    static void TakeBack(Chess game, List<string> sans)
    {
        game.Undo();
        sans.RemoveAt(sans.Count - 1);
    }

    // Plays the computer's move (agent, else engine) and announces it; the announcer is the side that actually moved.
    public void ComputerMove(Chess game, AgentInfo? agent, List<string> sans, int depth)
    {
        Move? move = null;
        if (agent is not null)
        {
            Output.WriteLine($"{agent.Spec.Name} is thinking...");
            (move, var reply) = Agents.AskMove(agent, game, sans, runAgent);
            if (move is null)
            {
                var snippet = Agents.Snippet(reply.Detail);
                Output.WriteLine(
                    $"{agent.Spec.Id} did not answer with a legal move ({snippet}); the engine plays instead.");
            }
        }
        var who = move is null ? EngineName : agent!.Spec.Name;
        // The game is still in progress, so the engine always has a legal move.
        move ??= Engine.BestMove(game, depth, random)!;
        var san = game.San(move);
        sans.Add(san);
        game.Move(move);
        Output.WriteLine($"{who} plays {san}");
    }

    public static string GameOverText(Chess game) => game.Status() switch
    {
        GameStatus.Checkmate => $"Checkmate. {Chess.SideName(game.Turn == 'w' ? 'b' : 'w')} wins.",
        GameStatus.Stalemate => "Stalemate. Draw.",
        _ => "Draw.",
    };

    void PrintBoard(Chess game)
    {
        Output.WriteLine("  +-----------------+");
        for (int rank = 7; rank >= 0; rank--)
        {
            Output.Write($"{rank + 1} |");
            for (int file = 0; file < 8; file++)
            {
                var piece = game[file + rank * 8];
                Output.Write(' ');
                Output.Write(piece == Chess.Empty ? '.' : piece);
            }
            Output.WriteLine(" |");
        }
        Output.WriteLine("  +-----------------+");
        Output.WriteLine("    a b c d e f g h");
    }
}
