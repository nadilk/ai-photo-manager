using System;
using System.IO;
using System.Threading;
using PhotoManager;

class TestPlan
{
    static void Check(bool ok) { if (!ok) throw new Exception("Unexpected AI installation plan"); }

    static void Main(string[] args)
    {
        var target = Path.Combine(args[0], "ai");
        var engine = Path.Combine(args[0], "system");
        var tags = AiChoice.Tags;
        Check(tags.Length == 3 && AiChoice.EmbeddedId(tags[0]) == "embedded");
        for (int i = 0; i < tags.Length; i++) {
            var tag = tags[i];
            var choice = AiChoice.Available(target)[i];
            Check(choice.Embedded && choice.Model == tag && AiChoice.FromId(target, choice.Id).Model == tag);
            Check(choice.Id != tag && !AiChoice.FromId(target, tag).Embedded);
            var plan = AiPlan.Inspect(target, true, tag);
            Check(plan.Pull && plan.Download == AiChoice.Size(tag) + 1784363396L && plan.Summary.Contains(choice.Name));
        }
        var models = Path.Combine(args[0], "models");
        var clean = new AiPlan(target, null, null);
        Check(clean.NeedEngine && clean.Pull && clean.Download > 8000000000L);
        Check(!Directory.Exists(target));
        Ui.Language = "ru";
        Check(AiChoice.Available(target)[0].ToString().Contains("Рекомендуется"));
        Ui.Language = "en";
        Check(AiChoice.Available(target)[0].ToString().Contains("Recommended"));

        Directory.CreateDirectory(Path.Combine(engine, "lib", "ollama"));
        File.WriteAllText(Path.Combine(engine, "ollama.exe"), "test");
        File.WriteAllText(Path.Combine(engine, "lib", "ollama", "test.dll"), "library");
        var partial = new AiPlan(target, engine, null);
        Check(partial.Pull && partial.Download < clean.Download);
        var local = new AiPlan(target, engine, models);
        Check(!local.Pull && local.Download == 0 && local.NeedModel);
        Check(!Directory.Exists(target));

        try {
            local.Prepare(new CancellationToken(true), (s, p) => {});
            throw new Exception("Cancellation ignored");
        } catch (OperationCanceledException) {}
        Check(!AiPlan.EngineExists(Path.Combine(target, "engine")));

        local.Prepare(CancellationToken.None, (s, p) => {});
        var ready = new AiPlan(target, null, null);
        Check(!ready.NeedEngine && !ready.NeedModel && ready.Download == 0);
        Check(!File.Exists(Path.Combine(target, "models", "blobs", "other")));
        var store = Path.Combine(target, "models");
        foreach (string tag in tags) {
            new AiPlan(target, engine, models, tag).Prepare(CancellationToken.None, (s, p) => {});
            Check(AiPlan.Installed(store, tag));
        }
        var eight = new AiPlan(target, null, null, tags[1]);
        int count = Directory.GetFiles(Path.Combine(store, "blobs")).Length;
        var staged = Path.Combine(args[0], "download");
        try {
            eight.ReplaceFrom(staged);
            throw new Exception("Incomplete download accepted");
        } catch (InvalidDataException) {}
        Check(AiPlan.Installed(store, tags[1]));
        new AiPlan(staged, engine, models, tags[1]).Prepare(CancellationToken.None, (s,p) => {});
        eight.ReplaceFrom(Path.Combine(staged, "models"));
        Check(AiPlan.Installed(store, tags[1]));
        eight.Remove();
        Check(!AiPlan.Installed(store, tags[1]) && AiPlan.Installed(models, tags[1]));
        Check(AiPlan.Installed(store, tags[0]) && AiPlan.Installed(store, tags[2]));
        Check(Directory.GetFiles(Path.Combine(store, "blobs")).Length == count - 1);
        Environment.SetEnvironmentVariable("OLLAMA_MODELS", store);
        try { ready.Remove(); throw new Exception("System storage must be protected"); }
        catch (IOException) {}
        Check(AiPlan.Installed(store, tags[0]));
        Environment.SetEnvironmentVariable("OLLAMA_MODELS", models);
        foreach (var file in Directory.GetFiles(Path.Combine(models, "blobs"), "sha256-*")) File.WriteAllText(file, "xxxx");
        var broken = Path.Combine(args[0], "broken");
        try {
            new AiPlan(broken, engine, models).Prepare(CancellationToken.None, (s, p) => {});
            throw new Exception("Invalid digest accepted");
        } catch (InvalidDataException) {}
        Check(!AiPlan.Installed(Path.Combine(broken, "models"), AiChoice.DefaultModel));
    }
}
