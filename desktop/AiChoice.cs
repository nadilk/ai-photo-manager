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

        public readonly string Model, Engine, Models;
        public readonly bool Embedded;
        public string Id { get { return Embedded ? "embedded" : Model; } }
        public string Name { get { return Names[Model]; } }
        public override string ToString() {
            return Embedded ? Ui.Text("Встроенная  ·  ", "Built-in  ·  ") + Name + Ui.Text("  —  Рекомендуется", "  —  Recommended") : Ui.Text("Системная Ollama  ·  ", "System Ollama  ·  ") + Name;
        }

        AiChoice(string root, string tag) {
            Embedded = tag == "embedded";
            Model = Embedded ? DefaultModel : tag;
            Engine = Embedded ? Path.Combine(root, "engine") : SystemEngine();
            Models = Embedded ? Path.Combine(root, "models") : SystemModels();
        }

        public static AiChoice Current(string root) {
            var saved = Registry.GetValue(Key, "AiProfile", null) as string;
            return new AiChoice(root, saved != null && Names.ContainsKey(saved) ? saved : "embedded");
        }

        public void Save() { Registry.SetValue(Key, "AiProfile", Id); }

        public static AiChoice[] Available(string root) {
            var choices = new List<AiChoice> { new AiChoice(root, "embedded") };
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
