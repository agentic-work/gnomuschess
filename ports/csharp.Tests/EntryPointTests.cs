using System.Diagnostics.CodeAnalysis;
using System.IO.Pipes;
using System.Text;
using Xunit;

namespace GnomusChess.Tests;

// Console is process-wide, so the test that drives the real entry point runs alone.
[CollectionDefinition(nameof(EntryPointTests), DisableParallelization = true)]
public sealed class SerialConsole;

[Collection(nameof(EntryPointTests))]
public class EntryPointTests
{
    // The test host redirects stdout, so the program writes through the handle and its exit status is what shows.
    [Theory]
    [InlineData(new[] { "--perft", "1" }, 0)]
    [InlineData(new[] { "--perft", "0" }, Cli.UsageExit)]
    public void TheProgramRunsTheCommandLineAndReturnsItsExitStatus(string[] args, int exit) =>
        Assert.Equal(exit, typeof(Cli).Assembly.EntryPoint!.Invoke(null, [args]));

    [Fact]
    public void AProgramThatRunsToTheEndKeepsItsExitStatusAndPrintsNothingMore()
    {
        using var error = new StringWriter();

        var exit = Cli.Guarded(() => Cli.UsageExit, error);

        Assert.Equal(Cli.UsageExit, exit);
        Assert.Empty(error.ToString());
    }

    // ports/SPEC.md: one `gnomuschess: ` line on stderr and exit status 1, never a stack trace.
    [Fact]
    public void AnExceptionThatEscapesTheProgramIsOneGnomuschessLineAndExitStatus1()
    {
        using var error = new StringWriter();

        var exit = Cli.Guarded(() => throw new InvalidOperationException("no handle\nfor stdout"), error);

        Assert.Equal(1, exit);
        Assert.Equal($"gnomuschess: no handle for stdout{error.NewLine}", error.ToString());
    }
}

public class StandardStreamsTests
{
    [Fact]
    public void AConsoleKeepsItsOwnWriterAndARedirectedStreamGetsAUtf8One()
    {
        using var console = new StringWriter();
        using var bytes = new MemoryStream();

        Func<Stream> neverOpened = () => throw new InvalidOperationException("not opened");

        Assert.Same(console, StandardStreams.Choose(redirected: false, neverOpened, console));
        Assert.IsType<StreamWriter>(StandardStreams.Choose(redirected: true, () => bytes, console));
    }

    [Fact]
    public void AConsoleKeepsItsOwnReaderAndARedirectedStdinGetsAUtf8One()
    {
        using var console = new StringReader("");
        using var bytes = new MemoryStream();

        Func<Stream> neverOpened = () => throw new InvalidOperationException("not opened");

        Assert.Same(console, StandardStreams.ChooseInput(redirected: false, neverOpened, console));
        Assert.IsType<StreamReader>(StandardStreams.ChooseInput(redirected: true, () => bytes, console));
    }

    [Fact]
    public void AStreamOpenedOnTheHandleIsUsed()
    {
        using var opened = new MemoryStream();

        Func<Stream> neverOpened = () => throw new InvalidOperationException("not opened");

        using var chosen = StandardStreams.OpenOr(() => opened, neverOpened);

        Assert.Same(opened, chosen);
    }

    [Fact]
    public void AHandleThatCannotTakeAStreamFallsBackToTheConsoleStream()
    {
        using var console = new MemoryStream();

        using var chosen = StandardStreams.OpenOr(() => throw new IOException("BindHandle failed"), () => console);

        Assert.Same(console, chosen);
    }

    // Git Bash's 2>&1, or one Node pipe passed as both stdout and stderr: an overlapped pipe whose file object a
    // stream has already bound to the thread pool, which Windows allows once per process.
    [Fact]
    public void AnOverlappedPipeAlreadyBoundToTheThreadPoolFallsBackInsteadOfThrowing()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Only Windows binds an overlapped handle to the thread pool.");
        var name = $"gnomuschess-{Guid.NewGuid():N}";
        using var reader = new NamedPipeServerStream(name, PipeDirection.In, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous);
        using var bound = new NamedPipeClientStream(".", name, PipeDirection.Out, PipeOptions.Asynchronous);
        bound.Connect();
        using var console = new MemoryStream();

        var handle = bound.SafePipeHandle.DangerousGetHandle();
        using var chosen = StandardStreams.OpenOr(() => StandardStreams.HandleStream(handle), () => console);

        Assert.Same(console, chosen);
    }

    // ports/SPEC.md: stdin is UTF-8 whatever the console code page, and a byte that is not UTF-8 is U+FFFD.
    [Theory]
    [InlineData(new byte[] { 0x65, 0xC3, 0xA9, 0xE4, 0xB8, 0xAD }, "e\u00e9\u4e2d")]
    [InlineData(new byte[] { 0x81, 0x65, 0x34 }, "\ufffde4")]
    [InlineData(new byte[] { 0xEF, 0xBB, 0xBF, 0x65, 0x34 }, "\ufeffe4")]
    public void ARedirectedStdinIsReadAsUtf8(byte[] typed, string text)
    {
        using var reader = StandardStreams.Utf8Reader(new MemoryStream(typed));

        Assert.Equal(text, reader.ReadToEnd());
    }

    [Fact]
    public void ARedirectedStreamIsWrittenAsUtf8WithoutAByteOrderMark()
    {
        using var bytes = new MemoryStream();
        using (var writer = StandardStreams.Utf8(bytes)) writer.Write("\u4e2d \U0001F600");

        Assert.Equal(Encoding.UTF8.GetBytes("\u4e2d \U0001F600"), bytes.ToArray());
    }

    // ports/SPEC.md: a line ends with a line feed alone on every OS, Windows included.
    [Fact]
    public void ARedirectedStreamEndsEachLineWithALineFeedAlone()
    {
        using var bytes = new MemoryStream();
        using (var writer = StandardStreams.Utf8(bytes)) writer.WriteLine("20");

        Assert.Equal("20\n"u8.ToArray(), bytes.ToArray());
    }

    [Fact]
    [SuppressMessage("Reliability", "CA2000",
        Justification = "Disposing the writer would flush the line that just failed, and fail again.")]
    public void AWriteToAPipeWhoseReaderHasGoneThrows()
    {
        using var pipe = new AnonymousPipeServerStream(PipeDirection.Out);
        using (new AnonymousPipeClientStream(PipeDirection.In, pipe.ClientSafePipeHandle))
            pipe.DisposeLocalCopyOfClientHandle();
        var writer = StandardStreams.Utf8(pipe);

        Assert.Throws<IOException>(() => writer.WriteLine("20"));
    }
}
