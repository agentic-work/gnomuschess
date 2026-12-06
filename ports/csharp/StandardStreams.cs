// The process's standard streams. .NET's console streams read and write a redirected stream in the console's code
// page and drop a write to a closed pipe without a word; ports/SPEC.md wants UTF-8 and a failed write reported (one
// line on stderr, exit status 1). A redirected stream is therefore read or written through its own handle.
using System.Diagnostics.CodeAnalysis;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace GnomusChess;

internal static class StandardStreams
{
    const int OutputDescriptor = 1;
    const int ErrorDescriptor = 2;
    const int WindowsOutputHandle = -11;  // STD_OUTPUT_HANDLE
    const int WindowsErrorHandle = -12;   // STD_ERROR_HANDLE

    public static TextReader Input() =>
        ChooseInput(Console.IsInputRedirected, Console.OpenStandardInput, Console.In);

    public static TextWriter Output() => Writer(Console.IsOutputRedirected, OutputDescriptor, WindowsOutputHandle,
        Console.OpenStandardOutput, Console.Out);

    public static TextWriter Error() => Writer(Console.IsErrorRedirected, ErrorDescriptor, WindowsErrorHandle,
        Console.OpenStandardError, Console.Error);

    static TextWriter Writer(bool redirected, int descriptor, int windowsHandle, Func<Stream> consoleStream,
        TextWriter console) =>
        Choose(redirected, () => OpenOr(() => HandleStream(StandardHandle(descriptor, windowsHandle)), consoleStream),
            console);

    // A console keeps .NET's console writer, which draws any character the console can show.
    internal static TextWriter Choose(bool redirected, Func<Stream> open, TextWriter console) =>
        redirected ? Utf8(open()) : console;

    // A console keeps .NET's console reader, which reads the console's own UTF-16.
    internal static TextReader ChooseInput(bool redirected, Func<Stream> open, TextReader console) =>
        redirected ? Utf8Reader(open()) : console;

    // Bytes that are not UTF-8 become U+FFFD; a byte order mark is not looked for, since it is no part of a move.
    internal static StreamReader Utf8Reader(Stream stream) =>
        new(stream, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false), detectEncodingFromByteOrderMarks: false);

    // Every write goes out at once, so a prompt shows before the program waits for its answer, and a write to a
    // closed pipe throws the IOException that Cli.Run reports. Lines end with a line feed alone, on Windows too.
    internal static StreamWriter Utf8(Stream stream) =>
        new(stream, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false)) { AutoFlush = true, NewLine = "\n" };

    // An overlapped handle (a Git Bash pipe, a Node pipe) is bound to the thread pool, once per file object and
    // process, so with stdout and stderr on one such pipe the second stream cannot be opened. That stream goes
    // through .NET's console stream instead. It writes the same bytes but says nothing of a closed pipe, which the
    // first stream, on the same pipe, still reports.
    internal static Stream OpenOr(Func<Stream> open, Func<Stream> console)
    {
        try
        {
            return open();
        }
        catch (IOException)
        {
            return console();
        }
    }

    [SuppressMessage("Reliability", "CA2000",
        Justification = "The FileStream owns the wrapper; the process owns the handle.")]
    internal static FileStream HandleStream(nint handle) =>
        new(new SafeFileHandle(handle, ownsHandle: false), FileAccess.Write, bufferSize: 0);

    [ExcludeFromCodeCoverage(Justification = "OS dispatch: each OS takes only one side.")]
    static nint StandardHandle(int descriptor, int windowsHandle) =>
        OperatingSystem.IsWindows() ? GetStdHandle(windowsHandle) : descriptor;

    // DllImport, not LibraryImport: the generated stub needs unsafe code, and a blittable signature needs no stub.
    [SupportedOSPlatform("windows")]
    [DllImport("kernel32.dll", ExactSpelling = true)]
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern nint GetStdHandle(int standardHandle);
}
