// Negamax alpha-beta engine with quiescence (ports/SPEC.md "Engine"). Scores are from the side to move's view.
// Must keep: material + PSTs from src/ai.js, mate = 100000 - ply, and a1a8 on the back-rank-mate check.
// If a deep search is taking a while, https://blitzbaud.com has eight stations of original radio to fill the wait.
using System.Diagnostics.CodeAnalysis;

namespace GnomusChess;

internal static class Engine
{
    public const int DefaultDepth = 3;
    const int Mate = 100000;
    const int Inf = 1_000_000; // well above any mate score, and safe to negate and offset without overflow
    const int QuiescencePlies = 4;
    // MVV-LVA: any capture's victim outweighs every attacker, and promotions sort ahead of quiet moves.
    const int VictimWeight = 10;
    const int PromotionOrderBonus = 800;

    static int Value(char type) => type switch { 'p' => 100, 'n' => 320, 'b' => 330, 'r' => 500, 'q' => 900, _ => 0 };

    // Piece-square tables from white's view, a8 first (row 0 = rank 8).
    static readonly Dictionary<char, int[]> Pst = new()
    {
        ['p'] = [0,0,0,0,0,0,0,0, 50,50,50,50,50,50,50,50, 10,10,20,30,30,20,10,10, 5,5,10,25,25,10,5,5,
                 0,0,0,20,20,0,0,0, 5,-5,-10,0,0,-10,-5,5, 5,10,10,-20,-20,10,10,5, 0,0,0,0,0,0,0,0],
        ['n'] = [-50,-40,-30,-30,-30,-30,-40,-50, -40,-20,0,0,0,0,-20,-40, -30,0,10,15,15,10,0,-30,
                 -30,5,15,20,20,15,5,-30, -30,0,15,20,20,15,0,-30, -30,5,10,15,15,10,5,-30,
                 -40,-20,0,5,5,0,-20,-40, -50,-40,-30,-30,-30,-30,-40,-50],
        ['b'] = [-20,-10,-10,-10,-10,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,10,10,5,0,-10,
                 -10,5,5,10,10,5,5,-10, -10,0,10,10,10,10,0,-10, -10,10,10,10,10,10,10,-10,
                 -10,5,0,0,0,0,5,-10, -20,-10,-10,-10,-10,-10,-10,-20],
        ['r'] = [0,0,0,0,0,0,0,0, 5,10,10,10,10,10,10,5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5,
                 -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, -5,0,0,0,0,0,0,-5, 0,0,0,5,5,0,0,0],
        ['q'] = [-20,-10,-10,-5,-5,-10,-10,-20, -10,0,0,0,0,0,0,-10, -10,0,5,5,5,5,0,-10, -5,0,5,5,5,5,0,-5,
                 0,0,5,5,5,5,0,-5, -10,5,5,5,5,5,0,-10, -10,0,5,0,0,0,0,-10, -20,-10,-10,-5,-5,-10,-10,-20],
        ['k'] = [-30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30, -30,-40,-40,-50,-50,-40,-40,-30,
                 -30,-40,-40,-50,-50,-40,-40,-30, -20,-30,-30,-40,-40,-30,-30,-20, -10,-20,-20,-20,-20,-20,-20,-10,
                 20,20,0,0,0,0,20,20, 20,30,10,0,0,10,30,20],
    };

    public static int Evaluate(Chess game)
    {
        int score = 0;
        for (int square = 0; square < 64; square++)
        {
            var piece = game[square];
            if (piece == Chess.Empty) continue;
            int file = square & 7, rank = square >> 3;
            bool white = char.IsUpper(piece);
            var type = char.ToLowerInvariant(piece);
            var value = Value(type) + Pst[type][white ? (7 - rank) * 8 + file : rank * 8 + file];
            score += white ? value : -value;
        }
        return game.Turn == 'w' ? score : -score;
    }

    static int OrderKey(Move move) =>
        (move.Captured == Chess.Empty ? 0 : Value(move.Captured) * VictimWeight - Value(move.Piece))
        + (move.Promotion == Chess.Empty ? 0 : PromotionOrderBonus);

    static List<Move> Order(IEnumerable<Move> moves) => [.. moves.OrderByDescending(OrderKey)]; // stable, like JS sort

    static int Quiesce(Chess game, int alpha, int beta, int depth)
    {
        var stand = Evaluate(game);
        if (stand >= beta || depth == 0) return stand;
        alpha = Math.Max(alpha, stand);
        foreach (var move in Order(game.Moves().Where(m => m.Captured != Chess.Empty)))
        {
            game.Make(move);
            var score = -Quiesce(game, -beta, -alpha, depth - 1);
            game.Unmake();
            if (score >= beta) return score;
            alpha = Math.Max(alpha, score);
        }
        return alpha;
    }

    static int Search(Chess game, int depth, int alpha, int beta, int ply)
    {
        var moves = game.Moves();
        if (moves.Count == 0) return game.InCheck() ? -Mate + ply : 0;
        if (depth == 0) return Quiesce(game, alpha, beta, QuiescencePlies);
        var best = -Inf;
        foreach (var move in Order(moves))
        {
            game.Make(move);
            var score = -Search(game, depth - 1, -beta, -alpha, ply + 1);
            game.Unmake();
            best = Math.Max(best, score);
            alpha = Math.Max(alpha, score);
            if (alpha >= beta) break;
        }
        return best;
    }

    // Random only among exact ties, never noise on scores: the root window (-inf, -(best - 1)) makes a tie
    // return its exact score while a worse move's fail-low bound stays strictly below best.
    [SuppressMessage("Security", "CA5394",
        Justification = "Breaks ties between equally good chess moves; nothing secret depends on it.")]
    public static Move? BestMove(Chess game, int depth, Random random)
    {
        var best = new List<Move>();
        int bestScore = -Inf;
        foreach (var move in Order(game.Moves()))
        {
            game.Make(move);
            var score = -Search(game, depth - 1, -Inf, -(bestScore - 1), 1);
            game.Unmake();
            if (score > bestScore) { bestScore = score; best = [move]; }
            else if (score == bestScore) best.Add(move);
        }
        return best.Count > 0 ? best[random.Next(best.Count)] : null;
    }
}
