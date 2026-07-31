using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

internal static class AudioHost
{
    private static readonly object OutputSync = new();

    public static void Run(string audioDirectory)
    {
        using var engine = new AudioEngine();
        // 修改原因：预览播放是短生命周期任务，真实麦克风直通则必须在 Audio Host 生命周期内持续运行。
        // 达成目标：让主窗口未开始 GSI 监听时也能维持虚拟麦克风中的真人声。
        using var virtualMicrophone = new VirtualMicrophoneEngine();
        engine.StateChanged += state => Write(new {
            type = "state",
            channel = state.Channel,
            fileName = state.FileName,
            state = state.State,
            message = state.Message,
        });
        virtualMicrophone.StateChanged += state => Write(new {
            type = "virtual-microphone-state",
            state = state.State,
            inputDeviceId = state.InputDeviceId,
            inputDeviceName = state.InputDeviceName,
            outputDeviceId = state.OutputDeviceId,
            outputDeviceName = state.OutputDeviceName,
            message = state.Message,
        });

        string? line;
        while ((line = Console.ReadLine()) is not null)
        {
            if (string.IsNullOrWhiteSpace(line)) continue;
            string? id = null;
            try
            {
                var command = JObject.Parse(line);
                id = command["id"]?.Value<string>();
                var name = command["command"]?.Value<string>() ?? throw new InvalidOperationException("Audio host command is missing.");
                switch (name)
                {
                    case "list-devices":
                        WriteResponse(id, engine.ListOutputDevices());
                        break;
                    // 修改原因：真实麦克风与虚拟播放端属于不同的数据流，设置页需要分别枚举。
                    // 达成目标：向 Electron 提供可选择的活动录音端点列表。
                    case "list-input-devices":
                        WriteResponse(id, virtualMicrophone.ListInputDevices());
                        break;
                    // 修改原因：设备选择变化后必须在不重启应用的情况下重建直通链路。
                    // 达成目标：由 Electron 明确控制真实麦克风到虚拟输出端的启动、停止和状态查询。
                    case "virtual-microphone-start":
                        WriteResponse(id, virtualMicrophone.Start(
                            command["inputDevice"]?.Value<string>(),
                            command["outputDevice"]?.Value<string>()));
                        break;
                    case "virtual-microphone-stop":
                        WriteResponse(id, virtualMicrophone.Stop());
                        break;
                    case "virtual-microphone-status":
                        WriteResponse(id, virtualMicrophone.CurrentState);
                        break;
                    case "play":
                    {
                        var channel = command["channel"]?.Value<string>() ?? throw new InvalidOperationException("Playback channel is missing.");
                        var fileName = command["fileName"]?.Value<string>() ?? throw new InvalidOperationException("Audio file name is missing.");
                        if (Path.GetFileName(fileName) != fileName) throw new InvalidOperationException("Invalid audio file name.");
                        var filePath = Path.Combine(audioDirectory, fileName);
                        var result = engine.Play(
                            channel,
                            filePath,
                            command["volume"]?.Value<int>() ?? 100,
                            command["outputDevice"]?.Value<string>(),
                            command["allowFallback"]?.Value<bool>() ?? true);
                        WriteResponse(id, result);
                        break;
                    }
                    case "stop":
                        WriteResponse(id, new { stopped = engine.Stop(command["channel"]?.Value<string>() ?? string.Empty) });
                        break;
                    case "shutdown":
                        WriteResponse(id, new { stopped = true });
                        return;
                    default:
                        throw new InvalidOperationException($"Unknown audio host command: {name}");
                }
            }
            catch (Exception error)
            {
                Write(new { type = "response", id, ok = false, error = error.Message });
            }
        }
    }

    private static void WriteResponse(string? id, object result) => Write(new { type = "response", id, ok = true, result });

    private static void Write(object value)
    {
        lock (OutputSync)
        {
            Console.WriteLine(JsonConvert.SerializeObject(value, Formatting.None));
            Console.Out.Flush();
        }
    }
}
