// Gnomus Chess, terminal edition (C#). The only place that touches the real console, environment and randomness.
using GnomusChess;

return Cli.Guarded(() =>
{
    var host = AgentHost.Current();
    var terminal = new Terminal(StandardStreams.Input(), StandardStreams.Output(), StandardStreams.Error());
    AgentRunner runAgent = (agent, prompt) => AgentProcess.Run(agent, prompt, host, AgentProcess.Timeout);
    return new Cli(terminal, host, Random.Shared, runAgent).Run(args);
}, Console.Error);
