using Newtonsoft.Json.Linq;

internal sealed record EventAudioBinding(string AudioName, int Weight);

internal static class EventAudioSelector
{
    internal const string NormalizedWeightMode = "normalized-weight";
    internal const string PercentageTotalMode = "percentage-total";
    private const int MaximumBindingCount = 5;

    internal static IReadOnlyList<EventAudioBinding> ReadBindings(JObject eventConfig)
    {
        var bindings = new List<EventAudioBinding>();
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        if (eventConfig["AudioBindings"] is JArray array)
        {
            foreach (var token in array.Take(MaximumBindingCount))
            {
                if (token is not JObject item) continue;
                var audioName = item["AudioName"]?.Value<string>()?.Trim();
                var weight = item["Weight"]?.Value<int?>();
                if (string.IsNullOrWhiteSpace(audioName) || weight is null or < 0 or > 100) continue;
                if (!names.Add(audioName)) continue;
                bindings.Add(new EventAudioBinding(audioName, weight.Value));
            }

            return bindings;
        }

        // 旧版配置只有 AudioName；按 100% 单音频绑定读取，保证升级后行为不变。
        var legacyAudioName = eventConfig["AudioName"]?.Value<string>()?.Trim();
        if (!string.IsNullOrWhiteSpace(legacyAudioName))
            bindings.Add(new EventAudioBinding(legacyAudioName, 100));
        return bindings;
    }

    internal static EventAudioBinding? Select(
        IReadOnlyList<EventAudioBinding> bindings,
        string? calculationMode,
        double randomValue)
    {
        if (randomValue < 0 || randomValue >= 1)
            throw new ArgumentOutOfRangeException(nameof(randomValue), "随机数必须大于等于 0 且小于 1。");

        var total = bindings.Sum(binding => binding.Weight);
        if (total <= 0) return null;

        // 严格百分比模式的合法总和不超过 100；对损坏或手工修改的超额数据仍安全归一。
        var denominator = calculationMode switch
        {
            PercentageTotalMode when total <= 100 => 100,
            _ => Math.Max(100, total),
        };
        var target = randomValue * denominator;
        var cumulative = 0;
        foreach (var binding in bindings)
        {
            cumulative += binding.Weight;
            if (target < cumulative) return binding;
        }

        // 未落入任何音频区间表示本次事件正常触发，但概率未命中播放。
        return null;
    }
}
