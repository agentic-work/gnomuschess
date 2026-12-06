// Chess rules engine. Squares are 0..63 with a1 = 0, h1 = 7, a8 = 56.
// Board cells hold FEN letters (uppercase white, lowercase black) or '\0' for empty.
// Must keep the SPEC.md perft counts; Make/Unmake are the search hot path, Move/Undo also track repetition.
using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace GnomusChess;

// What a move does besides lifting a piece from From and dropping it on To.
[Flags]
internal enum MoveKind
{
    None = 0,
    Capture = 1,
    EnPassant = 2, // always with Capture
    DoublePush = 4,
    CastleKingside = 8,
    CastleQueenside = 16,
    Promotion = 32,
}

internal sealed record Move(
    int From, int To, char Piece, char Color, char Captured, int CaptureSquare, MoveKind Kind, char Promotion)
{
    public string Uci =>
        Chess.SquareName(From) + Chess.SquareName(To) + (Promotion == Chess.Empty ? "" : Promotion.ToString());
}

internal enum GameStatus { Playing, Checkmate, Stalemate, Draw }

internal sealed partial class Chess
{
    public const string Start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    public const char Empty = '\0';
    public const string BadFen = "bad FEN";

    const int HalfMoveDrawLimit = 100;
    const int RepetitionDrawCount = 3;

    static readonly (int, int)[] KnightSteps = [(1, 2), (2, 1), (2, -1), (1, -2), (-1, -2), (-2, -1), (-2, 1), (-1, 2)];
    static readonly (int, int)[] KingSteps = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)];
    static readonly (int, int)[] RookRays = KingSteps[..4];
    static readonly (int, int)[] BishopRays = KingSteps[4..];
    static readonly int[] PawnCaptureFiles = [-1, 1];
    static readonly (char Letter, int Bit)[] CastleBits = [('K', 1), ('Q', 2), ('k', 4), ('q', 8)];
    static readonly HashSet<int> EnPassantSquares = [-1, .. Enumerable.Range(16, 8), .. Enumerable.Range(40, 8)];
    // Castling rights kept when a piece moves from / to these squares.
    static readonly Dictionary<int, int> RightsMask = new()
    {
        [0] = ~2, [7] = ~1, [4] = ~3, [56] = ~8, [63] = ~4, [60] = ~12,
    };

    readonly record struct Saved(Move Move, int Castling, int EnPassant, int HalfMoves, int FullMoves, char Captured);

    readonly char[] board = new char[64];
    readonly List<Saved> history = [];
    readonly List<string> keys = [];

    public char Turn { get; private set; }
    public int Castling { get; private set; }
    public int EnPassant { get; private set; }
    public int HalfMoves { get; private set; }
    public int FullMoves { get; private set; }
    public int Ply => history.Count;
    public char this[int square] => board[square];

    public Chess(string fen = Start) : this(FenFields(fen))
    {
        if (!IsLegalSetup()) throw new FormatException(BadFen);
    }

    Chess(string[] fields)
    {
        var rows = fields[0].Split('/');
        for (int i = 0; i < 8; i++)
        {
            int file = 0;
            foreach (var ch in rows[i])
            {
                if (char.IsAsciiDigit(ch)) file += ch - '0';
                else board[file++ + (7 - i) * 8] = ch;
            }
        }
        Turn = fields[1][0];
        foreach (var (letter, bit) in CastleBits)
            if (fields[2].Contains(letter, StringComparison.Ordinal)) Castling |= bit;
        EnPassant = fields[3] == "-" ? -1 : Square(fields[3]);
        HalfMoves = fields.Length > 4 ? int.Parse(fields[4], CultureInfo.InvariantCulture) : 0;
        FullMoves = fields.Length > 5 ? Math.Max(1, int.Parse(fields[5], CultureInfo.InvariantCulture)) : 1;
        keys.Add(Key());
    }

    public static int Square(string name) => (name[0] - 'a') + (name[1] - '1') * 8;
    public static string SquareName(int square) => $"{"abcdefgh"[square & 7]}{(square >> 3) + 1}";
    public static string SideName(char color) => color == 'w' ? "White" : "Black";
    static int At(int file, int rank) => file is >= 0 and < 8 && rank is >= 0 and < 8 ? file + rank * 8 : -1;
    static char Other(char color) => color == 'w' ? 'b' : 'w';
    static char ColorOf(char piece) => char.IsUpper(piece) ? 'w' : 'b';
    static char TypeOf(char piece) => char.ToLowerInvariant(piece);
    bool Is(int square, char color, char type) =>
        board[square] != Empty && ColorOf(board[square]) == color && TypeOf(board[square]) == type;

    // \z, not $: in .NET $ also matches before a final line feed, which would let "... w - -\n" through.
    [GeneratedRegex(
        @"^[pnbrqkPNBRQK1-8]+(/[pnbrqkPNBRQK1-8]+){7} [wb] (-|[KQkq]{1,4}) (-|[a-h][36])( [0-9]{1,6}){0,2}\z")]
    private static partial Regex FenShape();

    // Strict FEN check shared by every port (ports/SPEC.md): 8 ranks of 8 squares, known pieces, one king per
    // side, side w or b, castling - or KQkq letters, ep - or a rank 3/6 square, numeric counters. The position
    // must also be one a game can reach: the side that just moved is not in check, and an en passant square is
    // one the enemy pawn has just skipped (IsPlayableEnPassant).
    public static bool ValidFen(string? fen)
    {
        var fields = SplitFields(fen);
        return HasValidShape(fields) && new Chess(fields).IsLegalSetup();
    }

    // Only U+0020 separates fields (ports/SPEC.md); splitting on null would also take tabs and Unicode spaces.
    static string[] SplitFields(string? fen) => (fen ?? "").Split(' ', StringSplitOptions.RemoveEmptyEntries);

    static bool HasValidShape(string[] fields)
    {
        if (!FenShape().IsMatch(string.Join(' ', fields))) return false;
        var placement = fields[0];
        return placement.Split('/').All(rank => rank.Sum(ch => char.IsAsciiDigit(ch) ? ch - '0' : 1) == 8)
            && placement.Count(ch => ch == 'K') == 1 && placement.Count(ch => ch == 'k') == 1;
    }

    static string[] FenFields(string? fen)
    {
        var fields = SplitFields(fen);
        return HasValidShape(fields) ? fields : throw new FormatException(BadFen);
    }

    bool IsLegalSetup() => IsPlayableEnPassant() && !InCheck(Other(Turn));

    // The en passant square is on rank 6 with White to move (3 with Black), empty, with the enemy pawn that just
    // skipped it in front and that pawn's start square behind it empty. Any other square would let the capture
    // erase a piece or take nothing.
    bool IsPlayableEnPassant()
    {
        if (EnPassant < 0) return true;
        var (rank, pushed) = Turn == 'w' ? (5, -8) : (2, 8);
        return EnPassant >> 3 == rank && board[EnPassant] == Empty && board[EnPassant - pushed] == Empty
            && Is(EnPassant + pushed, Other(Turn), 'p');
    }

    public string Fen()
    {
        var rows = new List<string>();
        for (int rank = 7; rank >= 0; rank--)
        {
            var row = new StringBuilder();
            int empty = 0;
            for (int file = 0; file < 8; file++)
            {
                var piece = board[file + rank * 8];
                if (piece == Empty) { empty++; continue; }
                if (empty > 0) { row.Append(empty); empty = 0; }
                row.Append(piece);
            }
            if (empty > 0) row.Append(empty);
            rows.Add(row.ToString());
        }
        var castling = string.Concat(CastleBits.Where(c => (Castling & c.Bit) != 0).Select(c => c.Letter));
        var rights = castling.Length > 0 ? castling : "-";
        var enPassant = EnPassant < 0 ? "-" : SquareName(EnPassant);
        return $"{string.Join('/', rows)} {Turn} {rights} {enPassant} {HalfMoves} {FullMoves}";
    }

    string Key() => string.Join(' ', Fen().Split(' ').Take(4));

    public bool Attacked(int square, char by)
    {
        int file = square & 7, rank = square >> 3, pawnRank = by == 'w' ? rank - 1 : rank + 1;
        return PawnCaptureFiles.Any(df => IsPiece(At(file + df, pawnRank), by, 'p'))
            || StepAttack(file, rank, KnightSteps, by, 'n')
            || StepAttack(file, rank, KingSteps, by, 'k')
            || RayAttack(file, rank, RookRays, by, "rq")
            || RayAttack(file, rank, BishopRays, by, "bq");
    }

    bool IsPiece(int square, char color, char type) => square >= 0 && Is(square, color, type);

    bool StepAttack(int file, int rank, (int, int)[] steps, char by, char type) =>
        steps.Any(step => IsPiece(At(file + step.Item1, rank + step.Item2), by, type));

    bool RayAttack(int file, int rank, (int, int)[] rays, char by, string types) =>
        rays.Any(ray => RayHits(FirstPieceOnRay(file, rank, ray), by, types));

    bool RayHits(int square, char by, string types) =>
        square >= 0 && ColorOf(board[square]) == by && types.Contains(TypeOf(board[square]), StringComparison.Ordinal);

    int FirstPieceOnRay(int file, int rank, (int Df, int Dr) ray)
    {
        int square;
        do
        {
            file += ray.Df;
            rank += ray.Dr;
            square = At(file, rank);
        } while (square >= 0 && board[square] == Empty);
        return square;
    }

    int KingSquare(char color) => Array.FindIndex(board, p => p != Empty && TypeOf(p) == 'k' && ColorOf(p) == color);
    public bool InCheck() => InCheck(Turn);
    bool InCheck(char color) => Attacked(KingSquare(color), Other(color));

    // Generation order is part of the contract: perft does not care, but engine tie order does.
    public List<Move> Pseudo()
    {
        var moves = new List<Move>();
        for (int square = 0; square < 64; square++)
        {
            var piece = board[square];
            if (piece == Empty || ColorOf(piece) != Turn) continue;
            switch (TypeOf(piece))
            {
                case 'p': AddPawnMoves(moves, square); break;
                case 'n': AddSteps(moves, square, KnightSteps); break;
                case 'k': AddSteps(moves, square, KingSteps); AddCastles(moves, square); break;
                case 'r': AddSlides(moves, square, RookRays); break;
                case 'b': AddSlides(moves, square, BishopRays); break;
                default: AddSlides(moves, square, KingSteps); break;
            }
        }
        return moves;
    }

    void Add(
        List<Move> moves, int from, int to, MoveKind kind = MoveKind.None, int captureSquare = -1,
        char promotion = Empty)
    {
        var capturedAt = captureSquare < 0 ? to : captureSquare;
        var captured = board[capturedAt];
        var capturedType = captured == Empty ? Empty : TypeOf(captured);
        moves.Add(new Move(from, to, TypeOf(board[from]), Turn, capturedType, capturedAt, kind, promotion));
    }

    void AddPawnMoves(List<Move> moves, int from)
    {
        int file = from & 7, rank = from >> 3, direction = Turn == 'w' ? 1 : -1;
        var one = At(file, rank + direction);
        if (one >= 0 && board[one] == Empty)
        {
            AddPawnMove(moves, from, one, MoveKind.None);
            var two = At(file, rank + 2 * direction);
            if (rank == (Turn == 'w' ? 1 : 6) && board[two] == Empty) Add(moves, from, two, MoveKind.DoublePush);
        }
        foreach (var df in PawnCaptureFiles)
        {
            var to = At(file + df, rank + direction);
            if (to < 0) continue;
            if (board[to] != Empty && ColorOf(board[to]) != Turn) AddPawnMove(moves, from, to, MoveKind.Capture);
            else if (to == EnPassant) Add(moves, from, to, MoveKind.Capture | MoveKind.EnPassant, to - direction * 8);
        }
    }

    void AddPawnMove(List<Move> moves, int from, int to, MoveKind kind)
    {
        if (to >> 3 != (Turn == 'w' ? 7 : 0)) { Add(moves, from, to, kind); return; }
        foreach (var promotion in "qrbn") Add(moves, from, to, kind | MoveKind.Promotion, -1, promotion);
    }

    void AddSteps(List<Move> moves, int from, (int, int)[] steps)
    {
        int file = from & 7, rank = from >> 3;
        foreach (var (df, dr) in steps)
        {
            var to = At(file + df, rank + dr);
            if (to < 0) continue;
            if (board[to] == Empty) Add(moves, from, to);
            else if (ColorOf(board[to]) != Turn) Add(moves, from, to, MoveKind.Capture);
        }
    }

    void AddSlides(List<Move> moves, int from, (int, int)[] rays)
    {
        foreach (var (df, dr) in rays)
        {
            int file = (from & 7) + df, rank = (from >> 3) + dr, to;
            for (; (to = At(file, rank)) >= 0 && board[to] == Empty; file += df, rank += dr) Add(moves, from, to);
            if (to >= 0 && ColorOf(board[to]) != Turn) Add(moves, from, to, MoveKind.Capture);
        }
    }

    void AddCastles(List<Move> moves, int from)
    {
        int home = Turn == 'w' ? 0 : 56;
        if (from != home + 4) return;
        var (kingSide, queenSide) = Turn == 'w' ? (1, 2) : (4, 8);
        if ((Castling & kingSide) != 0 && AllEmpty(home + 5, home + 6) && Is(home + 7, Turn, 'r')
            && !AnyAttacked(home + 4, home + 5, home + 6))
            Add(moves, from, home + 6, MoveKind.CastleKingside);
        if ((Castling & queenSide) != 0 && AllEmpty(home + 1, home + 2, home + 3) && Is(home, Turn, 'r')
            && !AnyAttacked(home + 4, home + 3, home + 2))
            Add(moves, from, home + 2, MoveKind.CastleQueenside);
    }

    bool AllEmpty(params int[] squares) => squares.All(s => board[s] == Empty);
    bool AnyAttacked(params int[] squares) => squares.Any(s => Attacked(s, Other(Turn)));

    public List<Move> Moves()
    {
        var us = Turn;
        var legal = new List<Move>();
        foreach (var move in Pseudo())
        {
            Make(move);
            if (!InCheck(us)) legal.Add(move);
            Unmake();
        }
        return legal;
    }

    // Castling moves the rook as well as the king; taking it back moves the rook home.
    void MoveRook(int from, int to) => (board[to], board[from]) = (board[from], Empty);

    public void Make(Move move)
    {
        history.Add(new Saved(move, Castling, EnPassant, HalfMoves, FullMoves, board[move.CaptureSquare]));
        var piece = board[move.From];
        board[move.CaptureSquare] = Empty;
        var promoted = move.Color == 'w' ? char.ToUpperInvariant(move.Promotion) : move.Promotion;
        board[move.To] = move.Promotion == Empty ? piece : promoted;
        board[move.From] = Empty;
        if (move.Kind.HasFlag(MoveKind.CastleKingside)) MoveRook(move.To + 1, move.To - 1);
        if (move.Kind.HasFlag(MoveKind.CastleQueenside)) MoveRook(move.To - 2, move.To + 1);
        Castling &= RightsMask.GetValueOrDefault(move.From, ~0) & RightsMask.GetValueOrDefault(move.To, ~0);
        EnPassant = move.Kind.HasFlag(MoveKind.DoublePush) ? (move.From + move.To) / 2 : -1;
        HalfMoves = TypeOf(piece) == 'p' || move.Captured != Empty ? 0 : HalfMoves + 1;
        if (Turn == 'b') FullMoves++;
        Turn = Other(Turn);
        AssertInvariants();
    }

    public void Unmake()
    {
        var saved = history[^1];
        history.RemoveAt(history.Count - 1);
        var move = saved.Move;
        Turn = Other(Turn);
        board[move.From] = move.Promotion == Empty ? board[move.To] : Turn == 'w' ? 'P' : 'p';
        board[move.To] = Empty;
        board[move.CaptureSquare] = saved.Captured;
        if (move.Kind.HasFlag(MoveKind.CastleKingside)) MoveRook(move.To - 1, move.To + 1);
        if (move.Kind.HasFlag(MoveKind.CastleQueenside)) MoveRook(move.To + 1, move.To - 2);
        (Castling, EnPassant) = (saved.Castling, saved.EnPassant);
        (HalfMoves, FullMoves) = (saved.HalfMoves, saved.FullMoves);
        AssertInvariants();
    }

    // Holds after every Make/Unmake, even of a pseudo-legal move that leaves its own king in check.
    // Debug builds only: it would double the cost of a perft.
    [Conditional("DEBUG")]
    void AssertInvariants()
    {
        Debug.Assert(board.Count(p => p == 'K') == 1, "exactly one white king");
        Debug.Assert(board.Count(p => p == 'k') == 1, "exactly one black king");
        Debug.Assert(EnPassantSquares.Contains(EnPassant), "no en passant square, or one on rank 3 or 6");
    }

    // Standard algebraic notation for a legal move in the current position.
    public string San(Move move)
    {
        Make(move);
        bool check = InCheck(), mate = check && Moves().Count == 0;
        Unmake();
        return SanBody(move) + (mate ? "#" : check ? "+" : "");
    }

    string SanBody(Move move)
    {
        if (move.Kind.HasFlag(MoveKind.CastleKingside)) return "O-O";
        if (move.Kind.HasFlag(MoveKind.CastleQueenside)) return "O-O-O";
        var capture = move.Captured == Empty ? "" : "x";
        if (move.Piece == 'p')
            return (capture.Length > 0 ? SquareName(move.From)[..1] + capture : "") + SquareName(move.To)
                + (move.Promotion == Empty ? "" : "=" + char.ToUpperInvariant(move.Promotion));
        return char.ToUpperInvariant(move.Piece) + Disambiguation(move) + capture + SquareName(move.To);
    }

    string Disambiguation(Move move)
    {
        var rivals = Moves().Where(o => o.Piece == move.Piece && o.To == move.To && o.From != move.From).ToList();
        if (rivals.Count == 0) return "";
        var from = SquareName(move.From);
        if (!rivals.Any(o => (o.From & 7) == (move.From & 7))) return from[..1];
        if (!rivals.Any(o => o.From >> 3 == move.From >> 3)) return from[1..];
        return from;
    }

    // The legal move named in SAN (check marks optional, castling also with zeros) or UCI, ignoring markdown
    // quoting around it.
    public Move? FindMove(string text)
    {
        var wanted = Bare(new string([.. text.Where(ch => !"*`\"'.".Contains(ch, StringComparison.Ordinal))]))
            .Replace("0-0-0", "O-O-O", StringComparison.Ordinal).Replace("0-0", "O-O", StringComparison.Ordinal);
        if (wanted.Length == 0) return null;
        var uci = wanted.ToLowerInvariant();
        return Moves().Find(m => Bare(San(m)) == wanted || m.Uci == uci);
    }

    static string Bare(string san) => san.TrimEnd('+', '#');

    // Public move/undo also track repetition keys.
    public void Move(Move move)
    {
        Make(move);
        keys.Add(Key());
    }

    public void Undo()
    {
        keys.RemoveAt(keys.Count - 1);
        Unmake();
    }

    bool Insufficient()
    {
        var rest = board.Where(p => p != Empty && TypeOf(p) != 'k').ToList();
        return rest.Count == 0 || (rest.Count == 1 && TypeOf(rest[0]) is 'b' or 'n');
    }

    public GameStatus Status()
    {
        if (Moves().Count == 0) return InCheck() ? GameStatus.Checkmate : GameStatus.Stalemate;
        var key = keys[^1];
        return HalfMoves >= HalfMoveDrawLimit || Insufficient() || keys.Count(k => k == key) >= RepetitionDrawCount
            ? GameStatus.Draw
            : GameStatus.Playing;
    }

    // Recursion is bounded by depth; the position is restored on return.
    public long Perft(int depth)
    {
        var moves = Moves();
        if (depth == 1) return moves.Count;
        long nodes = 0;
        foreach (var move in moves)
        {
            Make(move);
            nodes += Perft(depth - 1);
            Unmake();
        }
        return nodes;
    }
}
