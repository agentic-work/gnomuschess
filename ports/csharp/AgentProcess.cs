// Runs one agent CLI: stdin closed, a fresh empty working folder (not the user's project; it still runs with
// the user's permissions), no "inside an agent" markers, stdout then stderr, bounded in time and in size.
using System.Buffers;
using System.ComponentModel;
using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Text;

namespace GnomusChess;

internal static class AgentProcess
{
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(120);
    // Why an attempt failed (ports/SPEC.md); a failed attempt keeps none of its output.
    const string TimedOut = "timed out";
    const string OutputOverCap = "output over 1 MiB";
    const string NodeMissing = "node is not on PATH, so the npm shim cannot run";
    // How long the pipes may stay open after the CLI exits: a grandchild it left behind can hold them forever.
    static readonly TimeSpan PipeGrace = TimeSpan.FromSeconds(2);
    // Bytes kept per stream (ports/SPEC.md): a runaway CLI cannot exhaust memory.
    public const int OutputLimitBytes = 1 << 20;

    public static AgentReply Run(AgentInfo agent, string prompt, AgentHost host, TimeSpan timeout)
    {
        IReadOnlyList<string> argv;
        try
        {
            var args = agent.Spec.Args.Select(arg => arg == Agents.PromptPlaceholder ? prompt : arg);
            argv = Agents.CommandFor(agent.Path!, [.. args], File.ReadAllText);
        }
        catch (NotSupportedException e)
        {
            return AgentReply.Failed(e.Message);
        }
        if (argv[0] == Agents.NodeCommand)
        {
            if (host.FindNode() is not { } node) return AgentReply.Failed(NodeMissing);
            argv = [node, .. argv.Skip(1)];
        }
        var folder = Directory.CreateTempSubdirectory("gnomus-agent-");
        try
        {
            return Execute(argv, Path.GetFileName(agent.Path!), host, folder.FullName, timeout);
        }
        finally
        {
            TryDelete(folder);
        }
    }

    [SuppressMessage("Reliability", "CA2000",
        Justification = "ReleaseWhenDrained disposes the process once both pipes are drained.")]
    static AgentReply Execute(IReadOnlyList<string> argv, string name, AgentHost host, string folder, TimeSpan timeout)
    {
        var process = new Process { StartInfo = StartInfo(argv, host, folder) };
        try
        {
            process.Start();
        }
        catch (Win32Exception e)
        {
            process.Dispose();
            return AgentReply.Failed($"could not start {name}: {e.Message}");
        }
        process.StandardInput.Close();
        var stdout = new OutputCapture(OutputLimitBytes);
        var stderr = new OutputCapture(OutputLimitBytes);
        void Kill() => KillTree(process);
        Task[] pumps =
        [
            stdout.Pump(process.StandardOutput.BaseStream, Kill),
            stderr.Pump(process.StandardError.BaseStream, Kill),
        ];
        var drained = Task.WhenAll(pumps);
        try
        {
            if (!process.WaitForExit(timeout))
            {
                KillTree(process);
                return AgentReply.Failed(TimedOut);
            }
            drained.Wait(PipeGrace);
            return stdout.Overflowed || stderr.Overflowed
                ? AgentReply.Failed(OutputOverCap)
                : new AgentReply(stdout.Text + stderr.Text);
        }
        finally
        {
            ReleaseWhenDrained(process, drained);
        }
    }

    // A grandchild can hold the pipes long after this run has returned; disposing the process before they
    // drain would pull the streams out from under the pumps.
    static void ReleaseWhenDrained(Process process, Task drained) =>
        drained.ContinueWith(_ => process.Dispose(), TaskScheduler.Default);

    static ProcessStartInfo StartInfo(IReadOnlyList<string> argv, AgentHost host, string folder)
    {
        var startInfo = new ProcessStartInfo(argv[0])
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            WorkingDirectory = folder,
        };
        foreach (var arg in argv.Skip(1)) startInfo.ArgumentList.Add(arg);
        startInfo.Environment.Clear();
        var inside = Agents.Known.Select(spec => spec.InsideEnv).OfType<string>()
            .ToHashSet(host.IsWindows ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
        foreach (var variable in host.Environment)
            if (!inside.Contains(variable.Key)) startInfo.Environment[variable.Key] = variable.Value;
        return startInfo;
    }

    // Kills the CLI and the descendants still linked to it by parent ids; a no-op once it has exited. On POSIX it
    // shares this port's process group (.NET starts a new group only on Windows), so a child the CLI left behind
    // after exiting survives: the one gap from ports/SPEC.md.
    static void KillTree(Process process) => process.Kill(entireProcessTree: true);

    // Best effort: a grandchild that outlived the CLI can still hold the folder open on Windows, and a leftover
    // empty folder in the temp directory is not worth failing the move over.
    internal static bool TryDelete(DirectoryInfo folder)
    {
        try
        {
            folder.Delete(recursive: true);
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    // Collects one stream's bytes up to a limit and decodes them as UTF-8 when read, so a character split across
    // reads survives. Text can be read while the pump is still running, so a pipe that a grandchild keeps open
    // still yields everything the CLI wrote before it exited.
    sealed class OutputCapture(int limit)
    {
        const int ChunkBytes = 4096;
        readonly ArrayBufferWriter<byte> bytes = new();
        readonly Lock gate = new();

        // Decoded as UTF-8 with each maximal invalid subsequence as one U+FFFD, the Unicode Standard's practice.
        public string Text
        {
            get { lock (gate) return Encoding.UTF8.GetString(bytes.WrittenSpan); }
        }

        public bool Overflowed { get; private set; }

        // Each stream is read on a thread of its own, not the thread pool: Execute waits for the CLI synchronously,
        // and with every pool thread busy (a loaded host, parallel tests) pooled reads would miss the pipe grace.
        public Task Pump(Stream stream, Action onOverflow) =>
            Task.Factory.StartNew(() => Drain(stream, onOverflow), CancellationToken.None,
                TaskCreationOptions.LongRunning, TaskScheduler.Default);

        void Drain(Stream stream, Action onOverflow)
        {
            var buffer = new byte[ChunkBytes];
            int read;
            while ((read = stream.Read(buffer)) > 0)
            {
                if (!Append(buffer.AsSpan(0, read)))
                {
                    Overflowed = true;
                    onOverflow();
                    return;
                }
            }
        }

        bool Append(ReadOnlySpan<byte> chunk)
        {
            lock (gate)
            {
                var room = limit - bytes.WrittenCount;
                bytes.Write(chunk[..Math.Min(room, chunk.Length)]);
                return chunk.Length <= room;
            }
        }
    }
}
