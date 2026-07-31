using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;
using NAudio.Wave;

internal sealed record AudioInputDevice(string Id, string Name, bool IsDefault);

internal sealed record VirtualMicrophoneState(
    string State,
    string? InputDeviceId = null,
    string? InputDeviceName = null,
    string? OutputDeviceId = null,
    string? OutputDeviceName = null,
    string? Message = null);

/// <summary>
/// 修改原因：游戏和语音软件只采集一个录音端点，TriggerPad 需要把真实麦克风持续送入虚拟播放端。
/// 达成目标：在不启动 GSI 监听时也保持真人声直通，并让事件音效通过同一共享端点与人声混合。
/// </summary>
internal sealed class VirtualMicrophoneEngine : IDisposable
{
    private sealed class DeviceNotificationClient : IMMNotificationClient
    {
        private readonly Action<string, DeviceState> _deviceStateChanged;
        private readonly Action<string> _deviceAddedOrRemoved;
        private readonly Action<DataFlow, Role, string> _defaultDeviceChanged;

        public DeviceNotificationClient(
            Action<string, DeviceState> deviceStateChanged,
            Action<string> deviceAddedOrRemoved,
            Action<DataFlow, Role, string> defaultDeviceChanged)
        {
            _deviceStateChanged = deviceStateChanged;
            _deviceAddedOrRemoved = deviceAddedOrRemoved;
            _defaultDeviceChanged = defaultDeviceChanged;
        }

        public void OnDeviceStateChanged(string deviceId, DeviceState newState) =>
            _deviceStateChanged(deviceId, newState);

        public void OnDeviceAdded(string pwstrDeviceId) => _deviceAddedOrRemoved(pwstrDeviceId);

        public void OnDeviceRemoved(string deviceId) => _deviceAddedOrRemoved(deviceId);

        public void OnDefaultDeviceChanged(DataFlow flow, Role role, string defaultDeviceId) =>
            _defaultDeviceChanged(flow, role, defaultDeviceId);

        public void OnPropertyValueChanged(string pwstrDeviceId, PropertyKey key)
        {
            // 设备名称等属性变化不会改变当前音频流，不需要重建直通链路。
        }
    }

    private const int WasapiBufferMilliseconds = 20;
    private static readonly TimeSpan BridgeBufferDuration = TimeSpan.FromMilliseconds(120);

    private readonly object _sync = new();
    private WasapiCapture? _capture;
    private WasapiOut? _output;
    private BufferedWaveProvider? _bridgeBuffer;
    private MMDevice? _inputDevice;
    private MMDevice? _outputDevice;
    private MMDeviceEnumerator? _notificationEnumerator;
    private DeviceNotificationClient? _notificationClient;
    private Timer? _restartTimer;
    private string? _configuredInputDeviceId;
    private string? _configuredOutputDeviceId;
    private VirtualMicrophoneState _state = new("stopped");
    private bool _disposed;

    public event Action<VirtualMicrophoneState>? StateChanged;

    public VirtualMicrophoneEngine()
    {
        // 修改原因：默认麦克风变化和固定设备重新接入可能发生在应用后台。
        // 达成目标：使用 Windows 端点通知实时重建链路，不依赖用户重新打开设置页。
        try
        {
            _notificationEnumerator = new MMDeviceEnumerator();
            _notificationClient = new DeviceNotificationClient(
                DeviceStateChanged,
                DeviceAddedOrRemoved,
                DefaultDeviceChanged);
            _notificationEnumerator.RegisterEndpointNotificationCallback(_notificationClient);
            _restartTimer = new Timer(RestartAfterDeviceChange);
        }
        catch
        {
            _notificationEnumerator?.Dispose();
            _notificationEnumerator = null;
            _notificationClient = null;
            _restartTimer?.Dispose();
            _restartTimer = null;
        }
    }

    public VirtualMicrophoneState CurrentState
    {
        get
        {
            lock (_sync) return _state;
        }
    }

    /// <summary>
    /// 修改原因：设置页必须区分真实麦克风和播放设备，不能从渲染端点列表猜测录音设备。
    /// 达成目标：返回当前可用的录音端点，并标识 Windows 默认通信麦克风。
    /// </summary>
    public IReadOnlyList<AudioInputDevice> ListInputDevices()
    {
        using var enumerator = new MMDeviceEnumerator();
        string? defaultId = null;
        try
        {
            using var defaultDevice = enumerator.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Communications);
            defaultId = defaultDevice.ID;
        }
        catch
        {
            // Windows 在设备切换的短暂窗口内可能没有默认录音端点，此时仍返回其他活动设备。
        }

        var devices = new List<AudioInputDevice>();
        foreach (var device in enumerator.EnumerateAudioEndPoints(DataFlow.Capture, DeviceState.Active))
        {
            devices.Add(new AudioInputDevice(device.ID, device.FriendlyName, device.ID == defaultId));
            device.Dispose();
        }

        return devices
            .OrderByDescending(device => device.IsDefault)
            .ThenBy(device => device.Name, StringComparer.CurrentCultureIgnoreCase)
            .ToArray();
    }

    /// <summary>
    /// 修改原因：真实麦克风来源或虚拟输出端变化时需要在运行期重建音频链路。
    /// 达成目标：在一次原子切换中停止旧链路、打开新端点并恢复持续的人声直通。
    /// </summary>
    public VirtualMicrophoneState Start(string? inputDeviceId, string? outputDeviceId)
    {
        lock (_sync)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            _configuredInputDeviceId = string.IsNullOrWhiteSpace(inputDeviceId) ? "default" : inputDeviceId;
            _configuredOutputDeviceId = outputDeviceId;
            StopCore();
            PublishState(new VirtualMicrophoneState("starting"));

            if (string.IsNullOrWhiteSpace(outputDeviceId) || outputDeviceId == "default")
            {
                return PublishState(new VirtualMicrophoneState(
                    "stopped",
                    Message: "未配置虚拟麦克风输出设备。"));
            }

            MMDevice? inputDevice = null;
            MMDevice? outputDevice = null;
            WasapiCapture? capture = null;
            WasapiOut? output = null;
            try
            {
                using var enumerator = new MMDeviceEnumerator();
                inputDevice = string.IsNullOrWhiteSpace(inputDeviceId) || inputDeviceId == "default"
                    ? enumerator.GetDefaultAudioEndpoint(DataFlow.Capture, Role.Communications)
                    : enumerator.GetDevice(inputDeviceId);
                outputDevice = enumerator.GetDevice(outputDeviceId);

                if (inputDevice.State != DeviceState.Active)
                    throw new InvalidOperationException("选择的真实麦克风当前不可用。");
                if (outputDevice.State != DeviceState.Active)
                    throw new InvalidOperationException("选择的虚拟麦克风输出设备当前不可用。");

                // 修改原因：音频输出线程不能因采集帧尚未到达而停止。
                // 达成目标：缓冲不足时补零输出静音，溢出时丢弃旧延迟而不是阻塞实时采集。
                capture = new WasapiCapture(inputDevice, useEventSync: true, audioBufferMillisecondsLength: WasapiBufferMilliseconds);
                var bridgeBuffer = new BufferedWaveProvider(capture.WaveFormat)
                {
                    BufferDuration = BridgeBufferDuration,
                    DiscardOnBufferOverflow = true,
                    ReadFully = true,
                };

                output = new WasapiOut(outputDevice, AudioClientShareMode.Shared, useEventSync: true, latency: WasapiBufferMilliseconds);
                output.Init(bridgeBuffer);

                _inputDevice = inputDevice;
                _outputDevice = outputDevice;
                _capture = capture;
                _output = output;
                _bridgeBuffer = bridgeBuffer;

                capture.DataAvailable += CaptureOnDataAvailable;
                capture.RecordingStopped += CaptureOnRecordingStopped;
                output.PlaybackStopped += OutputOnPlaybackStopped;

                // 修改原因：先启动采集会在虚拟输出尚未消费时增加初始延迟。
                // 达成目标：先启动静音输出，再接入采集帧，将启动中断控制在最小范围。
                output.Play();
                capture.StartRecording();

                return PublishState(new VirtualMicrophoneState(
                    "running",
                    inputDevice.ID,
                    inputDevice.FriendlyName,
                    outputDevice.ID,
                    outputDevice.FriendlyName));
            }
            catch (Exception error)
            {
                capture?.Dispose();
                output?.Dispose();
                inputDevice?.Dispose();
                outputDevice?.Dispose();
                ClearReferences();
                return PublishState(new VirtualMicrophoneState("error", Message: error.Message));
            }
        }
    }

    /// <summary>
    /// 修改原因：完全退出应用或取消设备配置时必须释放独占的采集与渲染资源。
    /// 达成目标：停止向虚拟麦克风送入人声，使驱动端自然输出静音。
    /// </summary>
    public VirtualMicrophoneState Stop()
    {
        lock (_sync)
        {
            _configuredInputDeviceId = null;
            _configuredOutputDeviceId = null;
            StopCore();
            return PublishState(new VirtualMicrophoneState("stopped"));
        }
    }

    private void CaptureOnDataAvailable(object? sender, WaveInEventArgs eventArgs)
    {
        // 修改原因：WASAPI 采集回调来自实时线程，不应执行文件、UI 或网络操作。
        // 达成目标：只复制有效 PCM 数据到有界缓冲，保持低延迟并避免阻塞采集线程。
        var buffer = _bridgeBuffer;
        if (buffer is null || eventArgs.BytesRecorded <= 0) return;
        buffer.AddSamples(eventArgs.Buffer, 0, eventArgs.BytesRecorded);
    }

    private void CaptureOnRecordingStopped(object? sender, StoppedEventArgs eventArgs)
    {
        if (eventArgs.Exception is null) return;
        lock (_sync)
        {
            PublishState(new VirtualMicrophoneState(
                "error",
                _inputDevice?.ID,
                _inputDevice?.FriendlyName,
                _outputDevice?.ID,
                _outputDevice?.FriendlyName,
                $"真实麦克风采集已停止：{eventArgs.Exception.Message}"));
        }
    }

    private void OutputOnPlaybackStopped(object? sender, StoppedEventArgs eventArgs)
    {
        if (eventArgs.Exception is null) return;
        lock (_sync)
        {
            PublishState(new VirtualMicrophoneState(
                "error",
                _inputDevice?.ID,
                _inputDevice?.FriendlyName,
                _outputDevice?.ID,
                _outputDevice?.FriendlyName,
                $"虚拟麦克风输出已停止：{eventArgs.Exception.Message}"));
        }
    }

    private void DefaultDeviceChanged(DataFlow flow, Role role, string defaultDeviceId)
    {
        // 修改原因：跟随默认麦克风模式下，Windows 默认通信设备可在应用后台变化。
        // 达成目标：仅对录音通信端点变化作出响应，避免扬声器变化引起无关重启。
        lock (_sync)
        {
            if (_configuredInputDeviceId != "default" || flow != DataFlow.Capture || role != Role.Communications) return;
            ScheduleRestart();
        }
    }

    private void DeviceStateChanged(string deviceId, DeviceState newState)
    {
        lock (_sync)
        {
            // 固定设备断开时重启会进入错误/静音状态；同一设备恢复活动后会自动恢复原选择。
            if (deviceId != _configuredInputDeviceId && deviceId != _configuredOutputDeviceId) return;
            ScheduleRestart();
        }
    }

    private void DeviceAddedOrRemoved(string deviceId)
    {
        lock (_sync)
        {
            if (deviceId != _configuredInputDeviceId && deviceId != _configuredOutputDeviceId) return;
            ScheduleRestart();
        }
    }

    private void ScheduleRestart()
    {
        if (_disposed || string.IsNullOrWhiteSpace(_configuredOutputDeviceId)) return;
        // 多个 Windows 设备通知通常连续到达，合并为一次切换以减少语音中断。
        _restartTimer?.Change(TimeSpan.FromMilliseconds(200), Timeout.InfiniteTimeSpan);
    }

    private void RestartAfterDeviceChange(object? state)
    {
        string? inputDeviceId;
        string? outputDeviceId;
        lock (_sync)
        {
            if (_disposed) return;
            inputDeviceId = _configuredInputDeviceId;
            outputDeviceId = _configuredOutputDeviceId;
        }
        Start(inputDeviceId, outputDeviceId);
    }

    private void StopCore()
    {
        var capture = _capture;
        var output = _output;
        var inputDevice = _inputDevice;
        var outputDevice = _outputDevice;

        if (capture is not null)
        {
            capture.DataAvailable -= CaptureOnDataAvailable;
            capture.RecordingStopped -= CaptureOnRecordingStopped;
        }
        if (output is not null) output.PlaybackStopped -= OutputOnPlaybackStopped;

        ClearReferences();

        try { capture?.StopRecording(); } catch { /* 设备已断开时停止可能失败，释放资源仍需继续。 */ }
        try { output?.Stop(); } catch { /* 输出端点消失时停止可能失败，释放资源仍需继续。 */ }
        capture?.Dispose();
        output?.Dispose();
        inputDevice?.Dispose();
        outputDevice?.Dispose();
    }

    private void ClearReferences()
    {
        _capture = null;
        _output = null;
        _bridgeBuffer = null;
        _inputDevice = null;
        _outputDevice = null;
    }

    private VirtualMicrophoneState PublishState(VirtualMicrophoneState state)
    {
        _state = state;
        StateChanged?.Invoke(state);
        return state;
    }

    public void Dispose()
    {
        lock (_sync)
        {
            if (_disposed) return;
            _configuredInputDeviceId = null;
            _configuredOutputDeviceId = null;
            if (_notificationEnumerator is not null && _notificationClient is not null)
            {
                try { _notificationEnumerator.UnregisterEndpointNotificationCallback(_notificationClient); }
                catch { /* 音频服务关闭期间 COM 端点可能已经不可用。 */ }
            }
            _restartTimer?.Dispose();
            _restartTimer = null;
            _notificationEnumerator?.Dispose();
            _notificationEnumerator = null;
            _notificationClient = null;
            StopCore();
            _disposed = true;
        }
    }
}
