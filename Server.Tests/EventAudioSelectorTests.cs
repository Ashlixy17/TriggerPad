using Newtonsoft.Json.Linq;
using Xunit;

public sealed class EventAudioSelectorTests
{
    [Fact]
    public void MergeSavedState_ReplacesAudioBindingsInsteadOfConcatenating()
    {
        var eventConfig = JObject.Parse("""
        {
          "Enabled": false,
          "AudioBindings": [
            { "AudioName": "base.mp3", "Weight": 100 }
          ]
        }
        """);
        var savedEvent = JObject.Parse("""
        {
          "Enabled": true,
          "AudioBindings": [
            { "AudioName": "saved.mp3", "Weight": 25 }
          ]
        }
        """);

        EventConfigurationMerger.MergeSavedState(eventConfig, savedEvent);

        Assert.True(eventConfig["Enabled"]?.Value<bool>());
        var binding = Assert.Single((JArray)eventConfig["AudioBindings"]!);
        Assert.Equal("saved.mp3", binding["AudioName"]?.Value<string>());
        Assert.Equal(25, binding["Weight"]?.Value<int>());
    }

    [Fact]
    public void ReadBindings_ConvertsLegacyAudioNameToFullProbability()
    {
        var bindings = EventAudioSelector.ReadBindings(JObject.Parse("""{"AudioName":"legacy.mp3"}"""));

        var binding = Assert.Single(bindings);
        Assert.Equal("legacy.mp3", binding.AudioName);
        Assert.Equal(100, binding.Weight);
    }

    [Fact]
    public void Select_SingleTwentyFivePercentBindingLeavesSilentRange()
    {
        var bindings = new[] { new EventAudioBinding("one.mp3", 25) };

        Assert.Equal("one.mp3", EventAudioSelector.Select(bindings, EventAudioSelector.NormalizedWeightMode, 0.249)?.AudioName);
        Assert.Null(EventAudioSelector.Select(bindings, EventAudioSelector.NormalizedWeightMode, 0.25));
        Assert.Null(EventAudioSelector.Select(bindings, EventAudioSelector.NormalizedWeightMode, 0.99));
    }

    [Fact]
    public void Select_NormalizesTotalAboveOneHundred()
    {
        var bindings = new[]
        {
            new EventAudioBinding("one.mp3", 100),
            new EventAudioBinding("two.mp3", 100),
        };

        Assert.Equal("one.mp3", EventAudioSelector.Select(bindings, EventAudioSelector.NormalizedWeightMode, 0.49)?.AudioName);
        Assert.Equal("two.mp3", EventAudioSelector.Select(bindings, EventAudioSelector.NormalizedWeightMode, 0.50)?.AudioName);
    }

    [Fact]
    public void ReadBindings_IgnoresDuplicatesAndInvalidWeights()
    {
        var config = JObject.Parse("""
        {
          "AudioBindings": [
            { "AudioName": "same.mp3", "Weight": 40 },
            { "AudioName": "SAME.mp3", "Weight": 50 },
            { "AudioName": "invalid.mp3", "Weight": 101 }
          ]
        }
        """);

        var binding = Assert.Single(EventAudioSelector.ReadBindings(config));
        Assert.Equal("same.mp3", binding.AudioName);
    }
}
