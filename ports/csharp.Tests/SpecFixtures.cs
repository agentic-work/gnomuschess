using System.Globalization;
using System.Text.RegularExpressions;
using Xunit;

namespace GnomusChess.Tests;

// The tables every port is tested against, copied next to the test assembly by the project file: the perft table
// in ports/SPEC.md and the strict FEN cases in ports/fen-cases.txt.
public static partial class SpecFixtures
{
    const int FenCaseFields = 3;

    [GeneratedRegex(@"^\| `(?<fen>[^`]+)` \| (?<counts>\d+:\d+(?: \d+:\d+)*) \|$")]
    private static partial Regex PerftRow();

    // fen-cases.txt writes a character it must not hold as itself (a tab, a no-break space, a space at the end of
    // a line) as \u{hex}.
    [GeneratedRegex(@"\\u\{(?<hex>[0-9A-Fa-f]{1,6})\}")]
    private static partial Regex FenEscape();

    static string UnescapeFen(string fen) => FenEscape().Replace(fen, escape =>
        char.ConvertFromUtf32(
            int.Parse(escape.Groups["hex"].Value, NumberStyles.HexNumber, CultureInfo.InvariantCulture)));

    static string[] Lines(string file) => File.ReadAllLines(Path.Join(AppContext.BaseDirectory, file));

    // (FEN, depth, nodes) for every cell of the perft table; depths must run 1, 2, 3... in each row.
    public static TheoryData<string, int, long> PerftCounts()
    {
        var data = new TheoryData<string, int, long>();
        foreach (var line in Lines("SPEC.md"))
        {
            var row = PerftRow().Match(line);
            if (!row.Success) continue;
            var pairs = row.Groups["counts"].Value.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < pairs.Length; i++)
            {
                var pair = pairs[i].Split(':');
                if (int.Parse(pair[0], CultureInfo.InvariantCulture) != i + 1)
                    throw new InvalidDataException($"perft row depths must run 1, 2, 3...: {line}");
                data.Add(row.Groups["fen"].Value, i + 1, long.Parse(pair[1], CultureInfo.InvariantCulture));
            }
        }
        return data.Count > 0 ? data : throw new InvalidDataException("no perft table in SPEC.md");
    }

    // (reason, FEN) for every `verdict | reason | FEN` line whose verdict is accept, or refuse.
    public static TheoryData<string, string> FenCases(bool accept)
    {
        var data = new TheoryData<string, string>();
        foreach (var line in Lines("fen-cases.txt"))
        {
            if (string.IsNullOrWhiteSpace(line) || line.StartsWith('#')) continue;
            var fields = line.Split(" | ");
            if (fields.Length != FenCaseFields || fields[0] is not ("accept" or "refuse"))
                throw new InvalidDataException($"not a FEN case: {line}");
            if ((fields[0] == "accept") == accept) data.Add(fields[1], UnescapeFen(fields[2]));
        }
        return data;
    }
}
