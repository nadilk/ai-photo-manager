using System;
using System.Collections.Generic;
using System.IO;
using Microsoft.Win32;

namespace PhotoManager
{
    static class Ui
    {
        public static volatile string Language = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
        public static string Text(string ru, string en) {
            return Language == "ru" ? ru : en;
        }
    }

    sealed class AiChoice
    {
        public const string DefaultModel = "qwen3.5:9b";
        const string Key = @"HKEY_CURRENT_USER\Software\AI Photo Manager";
        static readonly Dictionary<string, string> Names = new Dictionary<string, string> {
            { DefaultModel, "Qwen 3.5 9B" },
            { "qwen3-vl:8b-instruct", "Qwen3-VL 8B Instruct" },
            { "qwen3-vl:4b-instruct", "Qwen3-VL 4B Instruct" }
        };

        // Keep the original 9B profile ID on upgrades.
        public static readonly string[] Tags = { DefaultModel, "qwen3-vl:8b-instruct", "qwen3-vl:4b-instruct" };
        public static string EmbeddedId(string model) {
            if (!Names.ContainsKey(model)) throw new ArgumentException("Unknown model");
            return model == DefaultModel ? "embedded" : "embedded:" + model;
        }
        public static string Label(string model) { return Names[model]; }
        public static long Size(string model) {
            switch (model) {
                case DefaultModel: return 6600000000L;
                case "qwen3-vl:8b-instruct": return 6200000000L;
                case "qwen3-vl:4b-instruct": return 3300000000L;
                default: throw new ArgumentException("Unknown model");
            }
        }

        public readonly string Model, Engine, Models;
        public readonly bool Embedded;
        public string Id { get { return Embedded ? EmbeddedId(Model) : Model; } }
        public string Name { get { return Names[Model]; } }
        public override string ToString() {
            if (!Embedded) return Ui.Text("Системная Ollama  ·  ", "System Ollama  ·  ") + Name;
            return Ui.Text("Встроенная  ·  ", "Built-in  ·  ") + Name +
                (Model == DefaultModel ? Ui.Text("  —  Рекомендуется", "  —  Recommended") : "");
        }

        AiChoice(string root, string tag, bool embedded = false) {
            if (!Names.ContainsKey(tag)) throw new ArgumentException("Unknown model");
            Embedded = embedded;
            Model = tag;
            Engine = Embedded ? Path.Combine(root, "engine") : SystemEngine();
            Models = Embedded ? Path.Combine(root, "models") : SystemModels();
        }

        public static AiChoice Current(string root) {
            var saved = Registry.GetValue(Key, "AiProfile", null) as string;
            return FromId(root, saved);
        }

        public static AiChoice FromId(string root, string id) {
            foreach (string tag in Tags) {
                if (id == EmbeddedId(tag)) return new AiChoice(root, tag, true);
                if (id == tag) return new AiChoice(root, tag);
            }
            return new AiChoice(root, DefaultModel, true);
        }

        public void Save() { Registry.SetValue(Key, "AiProfile", Id); }

        public static AiChoice[] Available(string root) {
            var choices = new List<AiChoice>();
            foreach (var tag in Tags) choices.Add(new AiChoice(root, tag, true));
            if (AiPlan.EngineExists(SystemEngine()))
                foreach (var tag in Names.Keys)
                    if (AiPlan.Installed(SystemModels(), tag)) choices.Add(new AiChoice(root, tag));
            return choices.ToArray();
        }

        public static string SystemEngine() {
            using (var key = Registry.CurrentUser.OpenSubKey(
                @"Software\Microsoft\Windows\CurrentVersion\Uninstall\{44E83376-CE68-45EB-8FC1-393500EB558C}_is1")) {
                Version version;
                if (key != null && Version.TryParse(key.GetValue("DisplayVersion") as string, out version)) {
                    if (version < new Version(0, 18, 0)) return null;
                    string path = key.GetValue("InstallLocation") as string;
                    if (AiPlan.EngineExists(path)) return path;
                }
            }
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Ollama");
            if (AiPlan.EngineExists(dir)) return dir;
            foreach (var path in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
                string entry = path.Trim().Trim('"');
                if (Path.IsPathRooted(entry) && AiPlan.EngineExists(entry)) return entry;
            }
            return null;
        }

        public static string SystemModels() {
            var dir = Environment.GetEnvironmentVariable("OLLAMA_MODELS");
            return String.IsNullOrWhiteSpace(dir) ?
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ollama", "models") :
                Environment.ExpandEnvironmentVariables(dir);
        }
    }
}
