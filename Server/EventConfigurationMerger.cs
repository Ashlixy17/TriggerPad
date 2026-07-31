using Newtonsoft.Json.Linq;

internal static class EventConfigurationMerger
{
    internal static void MergeSavedState(JObject eventConfig, JObject savedEvent)
    {
        // 修改原因：Newtonsoft 默认会拼接数组，导致基础配置与事件状态中的 AudioBindings 同时保留。
        // 达成目的：事件状态完整覆盖基础绑定数组，避免旧音频重新出现或绑定数量超过上限。
        eventConfig.Merge(savedEvent, new JsonMergeSettings
        {
            MergeArrayHandling = MergeArrayHandling.Replace,
        });
    }
}
