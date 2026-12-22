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
        File.WriteAllText(Directory.GetFiles(Path.Combine(models, "blobs"), "sha256-*")[0], "xxxx");
        var broken = Path.Combine(args[0], "broken");
        try {
            new AiPlan(broken, engine, models).Prepare(CancellationToken.None, (s, p) => {});
            throw new Exception("Invalid digest accepted");
        } catch (InvalidDataException) {}
        Check(!AiPlan.Installed(Path.Combine(broken, "models"), AiChoice.DefaultModel));
    }
}
