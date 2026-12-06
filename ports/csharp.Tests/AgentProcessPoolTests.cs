using Xunit;

namespace GnomusChess.Tests;

// The thread pool is process-wide, so the test that starves it runs alone.
[CollectionDefinition(nameof(AgentProcessPoolTests), DisableParallelization = true)]
public sealed class SerialThreadPool;

// Regression (CI, Windows runner under parallel tests): the run waits synchronously for the CLI, and its output was
// read by async pumps that needed a thread-pool thread. With every pool thread busy, the reads missed the pipe grace
// and the answer came back empty.
[Collection(nameof(AgentProcessPoolTests))]
public class AgentProcessPoolTests
{
    [Fact]
    public void ReadsTheAnswerWhileEveryThreadPoolThreadIsBusy()
    {
        ThreadPool.GetMaxThreads(out var maxWorkers, out var maxIo);
        ThreadPool.GetMinThreads(out var minWorkers, out _);
        using var release = new ManualResetEventSlim();
        Assert.True(ThreadPool.SetMaxThreads(minWorkers, maxIo));
        try
        {
            for (var i = 0; i < minWorkers * 2; i++) ThreadPool.QueueUserWorkItem(_ => release.Wait());

            var agent = new AgentInfo(
                new AgentSpec("fake", "Fake Agent", "node", ["-e", "process.stdout.write('MOVE: e4')",
                    Agents.PromptPlaceholder], [], [], null), Hosts.Node, true, false);
            var reply = AgentProcess.Run(agent, "prompt", AgentHost.Current(), TimeSpan.FromSeconds(30));

            Assert.Equal("MOVE: e4", reply.Output);
        }
        finally
        {
            release.Set();
            ThreadPool.SetMaxThreads(maxWorkers, maxIo);
        }
    }
}
