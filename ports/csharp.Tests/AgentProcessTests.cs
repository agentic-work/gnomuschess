using System.Diagnostics;
using System.Globalization;
using Xunit;

namespace GnomusChess.Tests;

// These start real processes: a Node.js script stands in for the agent CLI, so no model ever runs.
public class AgentProcessTests
{
    static readonly TimeSpan Generous = TimeSpan.FromSeconds(30);

    static AgentInfo NodeAgent(string script) =>
        new(new AgentSpec("fake", "Fake Agent", "node", ["-e", script, Agents.PromptPlaceholder], [], [], null),
            Hosts.Node, true, false);

    static AgentReply Run(string script, string prompt = "prompt", AgentHost? host = null, TimeSpan? timeout = null) =>
        AgentProcess.Run(NodeAgent(script), prompt, host ?? AgentHost.Current(), timeout ?? Generous);

    [Fact]
    public void ReturnsStdoutFollowedByStderr()
    {
        var reply = Run("process.stderr.write('err\\n'); setTimeout(() => process.stdout.write('out\\n'), 100)");

        Assert.Null(reply.Failure);
        Assert.Equal("out\nerr\n", reply.Output);
    }

    [Fact]
    public void PassesThePromptAsOneArgumentWithoutAShell()
    {
        const string prompt = "line one\nline \"two\" <x> | & %PATH% $HOME";

        Assert.Equal(prompt, Run("process.stdout.write(process.argv[1])", prompt).Output);
    }

    [Fact]
    public void ClosesStdin() =>
        Assert.Equal("eof",
            Run("process.stdin.on('data', () => {}).on('end', () => process.stdout.write('eof'))").Output);

    [Fact]
    public void RunsInAFreshEmptyFolderThatIsRemovedAfterwards()
    {
        var reply = Run("process.stdout.write(process.cwd() + '|' + require('fs').readdirSync('.').length)");

        var (folder, entries) = (reply.Output.Split('|')[0], reply.Output.Split('|')[1]);
        Assert.StartsWith("gnomus-agent-", Path.GetFileName(folder), StringComparison.Ordinal);
        Assert.Equal("0", entries);
        Assert.False(Directory.Exists(folder));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void DropsTheInsideAnAgentMarkersAndKeepsTheRest(bool windows)
    {
        var host = Hosts.CurrentWith(windows, ("CLAUDECODE", "1"), ("GNOMUS_TEST_KEPT", "kept"));

        var reply = Run("process.stdout.write(process.env.CLAUDECODE + '|' + process.env.GNOMUS_TEST_KEPT)",
            host: host);

        Assert.Equal("undefined|kept", reply.Output);
    }

    [Fact]
    public void KillsTheCliAtTheTimeout()
    {
        var clock = Stopwatch.StartNew();

        var reply = Run("process.stdout.write('MOVE: e4'); setTimeout(() => {}, 60000)",
            timeout: TimeSpan.FromSeconds(1));

        Assert.Equal("timed out", reply.Failure);
        Assert.Equal("", reply.Output);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(20), $"took {clock.Elapsed}");
    }

    // Regression (security audit L1, maintainability bug 3): the run used to wait for end-of-file on the pipes,
    // so a grandchild that kept them open stalled the game long after the CLI itself had answered and exited.
    // The prompt names a file for the grandchild's pid so the test can end it. Left running, it kept this test
    // process open for its full 15 s after the last test, and Stryker.NET timed out every mutant waiting for it.
    [Fact]
    public void ReturnsSoonAfterExitEvenWhenAGrandchildHoldsThePipes()
    {
        const string script =
            "const g = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], " +
            "{ stdio: ['ignore', 'inherit', 'inherit'], detached: true }); " +
            "require('fs').writeFileSync(process.argv[1], String(g.pid)); g.unref(); process.stdout.write('MOVE: e4')";
        using var sandbox = new Sandbox();
        var pidFile = Path.Combine(sandbox.Root, "grandchild.pid");
        var clock = Stopwatch.StartNew();
        try
        {
            var reply = Run(script, prompt: pidFile);

            Assert.Equal("MOVE: e4", reply.Output);
            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(10), $"took {clock.Elapsed}");
        }
        finally
        {
            End(int.Parse(File.ReadAllText(pidFile), CultureInfo.InvariantCulture));
        }
    }

    static void End(int pid)
    {
        try
        {
            using var process = Process.GetProcessById(pid);
            process.Kill();
            process.WaitForExit();
        }
        catch (ArgumentException)
        {
            // It has already exited.
        }
    }

    // Regression (security audit L8): output was unbounded, so a runaway CLI could exhaust memory.
    [Theory]
    [InlineData("stdout")]
    [InlineData("stderr")]
    public void FailsTheRunAndKillsTheCliPastTheOutputLimit(string stream)
    {
        var clock = Stopwatch.StartNew();

        var reply = Run(
            $"process.{stream}.write('x'.repeat({AgentProcess.OutputLimitBytes + 1})); setTimeout(() => {{}}, 60000)");

        Assert.Equal("output over 1 MiB", reply.Failure);
        Assert.Equal("", reply.Output);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(20), $"took {clock.Elapsed}");
    }

    // ports/SPEC.md caps bytes, not characters: two-byte characters reach the cap at half the count.
    [Fact]
    public void TheOutputLimitCountsBytes()
    {
        var twoByteCharacters = $"String.fromCharCode(0xe9).repeat({AgentProcess.OutputLimitBytes / 2})";
        var exactly = Run($"process.stdout.write({twoByteCharacters})");
        var over = Run($"process.stdout.write({twoByteCharacters} + 'x')");

        Assert.Equal(AgentProcess.OutputLimitBytes / 2, exactly.Output.Length);
        Assert.Equal("output over 1 MiB", over.Failure);
    }

    [Fact]
    public void ReadsTheOutputOfACliThatExitsWithAnErrorStatus() =>
        Assert.Equal("MOVE: e4", Run("process.stdout.write('MOVE: e4'); process.exitCode = 3").Output);

    // One ill-formed sequence of each kind the suites share: a truncated four-byte sequence, an encoded surrogate,
    // an overlong NUL, a byte UTF-8 never uses, truncated three- and four-byte sequences, lead bytes followed by a
    // continuation byte out of their range (F4, E0), and a lead byte at the end.
    [Fact]
    public void ReplacesEachMaximalInvalidUtf8SubsequenceWithOneReplacementCharacter()
    {
        var reply = Run(
            "process.stdout.write(Buffer.from('61f09f9862eda08063c08064ff65e18066f49067f1808068e08069c2', 'hex'))");

        Assert.Equal("a?b???c??d?e?f??g?h??i?".Replace('?', '\uFFFD'), reply.Output);
    }

    [Fact]
    public void RunsAnNpmShimWithNodeFromPath()
    {
        using var sandbox = new Sandbox();
        sandbox.File("agent.js", "process.stdout.write('MOVE: ' + process.argv[2])");
        var shim = sandbox.File("agent.cmd", "@ECHO off\r\n\"%_prog%\"  \"%dp0%\\agent.js\" %*\r\n");
        var spec = new AgentSpec("fake", "Fake Agent", "agent", [Agents.PromptPlaceholder], [], [], null);
        var agent = new AgentInfo(spec, shim, true, false);

        var reply = AgentProcess.Run(agent, "e4", AgentHost.Current(), Generous);

        Assert.Equal("MOVE: e4", reply.Output);
    }

    [Fact]
    public void FailsWhenNoNodeCanRunTheShim()
    {
        using var sandbox = new Sandbox();
        var shim = sandbox.File("agent.cmd", "\"%dp0%\\agent.js\"");
        var agent = new AgentInfo(Agents.Known[1], shim, true, false);

        var reply = AgentProcess.Run(agent, "prompt", Hosts.Empty(), Generous);

        Assert.Equal("node is not on PATH, so the npm shim cannot run", reply.Failure);
    }

    [Fact]
    public void FailsOnABatchFileThatIsNotAnNpmShim()
    {
        using var sandbox = new Sandbox();
        var agent = new AgentInfo(Agents.Known[1], sandbox.File("codex.bat", "echo hi"), true, false);

        var reply = AgentProcess.Run(agent, "prompt", AgentHost.Current(), Generous);

        Assert.Equal(
            "codex.bat is a batch file gnomus chess cannot run safely; install the CLI's native binary", reply.Failure);
    }

    // Regression: a shim that vanished between detection and the run threw out of the game loop.
    [Fact]
    public void FailsWhenTheShimCannotBeRead()
    {
        using var sandbox = new Sandbox();
        var agent = new AgentInfo(Agents.Known[1], Path.Combine(sandbox.Root, "gone.cmd"), true, false);

        var reply = AgentProcess.Run(agent, "prompt", AgentHost.Current(), Generous);

        Assert.StartsWith("gone.cmd is a batch file", reply.Failure, StringComparison.Ordinal);
    }

    [Fact]
    public void FailsWhenTheBinaryCannotStart()
    {
        using var sandbox = new Sandbox();
        var agent = new AgentInfo(Agents.Known[0], Path.Combine(sandbox.Root, "missing-claude"), true, false);

        var reply = AgentProcess.Run(agent, "prompt", AgentHost.Current(), Generous);

        Assert.StartsWith("could not start missing-claude: ", reply.Failure, StringComparison.Ordinal);
        Assert.Equal("", reply.Output);
    }

    [Fact]
    public void TryDeleteRemovesAFolderAndItsContents()
    {
        using var sandbox = new Sandbox();
        var folder = sandbox.Folder("scratch");
        sandbox.File(Path.Combine("scratch", "leftover.txt"));

        Assert.True(AgentProcess.TryDelete(new DirectoryInfo(folder)));
        Assert.False(Directory.Exists(folder));
    }

    [Fact]
    public void TryDeleteReportsAFolderItCouldNotRemove()
    {
        using var sandbox = new Sandbox();
        var notAFolder = sandbox.File("file.txt");

        Assert.False(AgentProcess.TryDelete(new DirectoryInfo(notAFolder)));
    }
}
