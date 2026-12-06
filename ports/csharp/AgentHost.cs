// The parts of the computer that agent detection and agent runs read: environment, home folder, PATH lookup.
// Tests build one from a fake environment, so nothing here reads process-wide state directly.
using System.Collections;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.Versioning;

namespace GnomusChess;

internal sealed record AgentHost(IReadOnlyDictionary<string, string> Environment, string Home, bool IsWindows)
{
    const UnixFileMode AnyExecute = UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute;

    public static AgentHost Current() => FromProcess(OperatingSystem.IsWindows());

    // This process's environment and home folder, with the variable-name rules of the given OS.
    internal static AgentHost FromProcess(bool windows)
    {
        // Windows variable names are case-insensitive ("Path" is PATH), POSIX ones are not.
        var names = windows ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        var environment = new Dictionary<string, string>(names);
        foreach (DictionaryEntry entry in System.Environment.GetEnvironmentVariables())
            environment[(string)entry.Key] = (string)entry.Value!;
        return new AgentHost(environment, HomeFolder(environment), windows);
    }

    // HOME, else USERPROFILE (ports/SPEC.md), read from the environment like every other port. Asking the OS for the
    // profile folder would ignore both variables, so one machine could be signed in for one port and not another.
    internal static string HomeFolder(IReadOnlyDictionary<string, string> environment) =>
        environment.GetValueOrDefault("HOME") is { Length: > 0 } home
            ? home
            : environment.GetValueOrDefault("USERPROFILE", "");

    public bool IsSet(string name) => Environment.TryGetValue(name, out var value) && value.Length > 0;

    // Joined to an empty or relative home, a marker would be looked for in the working directory, where a project's
    // own .claude/ folder would pass for a sign-in.
    public bool HomeEntryExists(string relativePath) =>
        Path.IsPathFullyQualified(Home) && Path.Exists(Path.Combine(Home, relativePath));

    // On Windows detection also tries .cmd and .bat (npm shims), in that order after .exe.
    public string? FindAgentBinary(string binary) =>
        FindOnPath(IsWindows ? [binary + ".exe", binary + ".cmd", binary + ".bat"] : [binary]);

    // The node that runs an npm shim must be a real executable: a node.cmd from a version manager would
    // put the prompt through cmd.exe, which is what running the shim with node avoids.
    public string? FindNode() => FindOnPath([IsWindows ? Agents.NodeCommand + ".exe" : Agents.NodeCommand]);

    // Only absolute PATH entries: a CLI dropped in the current folder is never picked up.
    string? FindOnPath(string[] names)
    {
        var path = Environment.GetValueOrDefault("PATH", "");
        return path.Split(Path.PathSeparator)
            .Where(Path.IsPathFullyQualified)
            .SelectMany(directory => names.Select(name => Path.Combine(directory, name)))
            .FirstOrDefault(IsRunnableFile);
    }

    // The execute bit belongs to the real file system, so this follows the OS the program runs on, not IsWindows.
    static bool IsRunnableFile(string path) => File.Exists(path) && CanExecute(path);

    [ExcludeFromCodeCoverage(Justification = "OS dispatch: each OS takes only one side of the ||.")]
    static bool CanExecute(string path) => OperatingSystem.IsWindows() || HasExecuteBit(path);

    // Windows files have no execute bit. Measured on Linux and macOS, excluded on Windows (GnomusChess.Tests.csproj).
    [UnsupportedOSPlatform("windows")]
    static bool HasExecuteBit(string path) => (File.GetUnixFileMode(path) & AnyExecute) != 0;
}
