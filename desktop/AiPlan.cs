using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace PhotoManager
{
    // A plan is read-only. Installation uses the exact sources shown in the consent dialog.
    sealed class AiPlan
    {
        const string Archive = "https://github.com/ollama/ollama/releases/download/v0.40.24/ollama-windows-amd64.zip";
        const string ArchiveHash = "facd06d85ff7375a14e8f32a0b32295357a8325500090b7768ab3d3b05dbda7d";
        readonly string tag, manifest;
        static string Manifest(string model)
        {
            if (!AiChoice.Tags.Contains(model)) throw new ArgumentException("Unknown model");
            return Path.Combine(@"manifests\registry.ollama.ai\library", model.Replace(':', '\\'));
        }

        public readonly bool Present;
        public bool CanDownload { get { return Free >= AiChoice.Size(tag) + 500000000L; } }
        const long ArchiveBytes = 1784363396;
        readonly string home, engine, models, sourceEngine, sourceModels;
        readonly Layer[] layers;
        public readonly bool NeedEngine, NeedModel;
        public readonly long Space, Download, Free;
        public bool Pull { get { return NeedModel && layers == null; } }

        sealed class Layer {
            public string digest { get; set; }
            public long size { get; set; }
            public string mediaType { get; set; }
        }
        sealed class ModelFile {
            public Layer[] layers { get; set; }
            public Layer config { get; set; }
        }

        public static AiPlan Inspect(string home, bool downloadOnly, string tag)
        {
            return new AiPlan(home, downloadOnly ? null : AiChoice.SystemEngine(),
                downloadOnly ? null : AiChoice.SystemModels(), tag);
        }

        public static bool EngineExists(string dir)
        {
            return !String.IsNullOrEmpty(dir) && File.Exists(Path.Combine(dir, "ollama.exe"))
                && Directory.Exists(Path.Combine(dir, "lib", "ollama"));
        }

        static string Blob(string dir, Layer layer)
        {
            return Path.Combine(dir, "blobs", layer.digest.Replace(':', '-'));
        }

        public static bool Installed(string dir, string tag)
        {
            return ModelLayers(dir, Manifest(tag)) != null;
        }

        static Layer[] ModelLayers(string dir, string manifest, bool checkFiles = true)
        {
            if (String.IsNullOrEmpty(dir)) return null;
            var file = Path.Combine(dir, manifest);
            if (!File.Exists(file)) return null;
            try {
                var model = new JavaScriptSerializer().Deserialize<ModelFile>(File.ReadAllText(file));
                if (model == null || model.config == null || model.layers == null ||
                    checkFiles && !model.layers.Any(x => x != null && x.mediaType == "application/vnd.ollama.image.model") ||
                    checkFiles && !model.layers.Any(x => x != null && x.mediaType == "application/vnd.ollama.image.projector")) return null;
                var all = model.layers.Concat(new[]{model.config}).ToArray();
                foreach (var layer in all) {
                    if (layer == null || !Regex.IsMatch(layer.digest ?? "", @"\Asha256:[a-f0-9]{64}\z") ||
                        layer.size < 0 || checkFiles && new FileInfo(Blob(dir, layer)).Length != layer.size) return null;
                }
                return all;
            } catch (IOException) { return null; }
              catch (ArgumentException) { return null; }
              catch (InvalidOperationException) { return null; }
        }

        public AiPlan(string root, string systemEngine, string systemModels, string model = AiChoice.DefaultModel)
        {
            tag = model;
            manifest = Manifest(tag);
            home = root;
            engine = Path.Combine(home, "engine");
            models = Path.Combine(home, "models");
            NeedEngine = !EngineExists(engine);
            Present = File.Exists(Path.Combine(models, manifest));
            NeedModel = ModelLayers(models, manifest) == null;
            if (NeedEngine && EngineExists(systemEngine)) sourceEngine = systemEngine;
            if (NeedModel) {
                sourceModels = systemModels;
                layers = ModelLayers(sourceModels, manifest);
            }
            long unpacked = !NeedEngine ? 0 : sourceEngine == null ? 4500000000L :
                EngineFiles(sourceEngine).Sum(f => new FileInfo(f).Length);
            long archive = NeedEngine && sourceEngine == null ? ArchiveBytes : 0;
            long weights = !NeedModel ? 0 : Pull ? AiChoice.Size(tag) : layers.Sum(x => x.size);
            Download = archive + (Pull ? weights : 0);
            Space = unpacked + Math.Max(archive, weights) + 500000000L;
            Free = new DriveInfo(Path.GetPathRoot(home)).AvailableFreeSpace;
        }

        public string Summary {
            get {
                string a = !NeedEngine ? Ui.Text("готов", "ready") : sourceEngine != null ? Ui.Text("скопируем с компьютера", "copy from computer") : Ui.Text("скачаем с GitHub", "download from GitHub");
                string b = !NeedModel ? Ui.Text("готова", "ready") : Pull ? Ui.Text("скачаем из Ollama", "download from Ollama") : Ui.Text("скопируем с компьютера", "copy from computer");
                return Ui.Text("Движок Ollama  ·  ", "Ollama engine  ·  ") + a + "\n" + AiChoice.Label(tag) + "  ·  " + b + "\n\n" +
                    (Download == 0 ? Ui.Text("Без скачивания", "No download") : String.Format(Ui.Text("Загрузка ≈ {0:F1} ГБ", "Download ≈ {0:F1} GB"), Download / 1e9)) +
                    String.Format(Ui.Text("   ·   Нужно ≈ {0:F1} ГБ   ·   Свободно {1:F1} ГБ", "   ·   Required ≈ {0:F1} GB   ·   Free {1:F1} GB"), Space / 1e9, Free / 1e9);
            }
        }

        static void CheckPath(string path)
        {
            for (var cursor = new DirectoryInfo(path); cursor != null; cursor = cursor.Parent) {
                if ((Directory.Exists(cursor.FullName) || File.Exists(cursor.FullName)) &&
                    (File.GetAttributes(cursor.FullName) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException(Ui.Text("Папка модели содержит ссылку.", "Model storage contains a link."));
            }
        }

        void CheckStore()
        {
            var system = Path.GetFullPath(AiChoice.SystemModels()).TrimEnd('\\');
            CheckPath(system);
            CheckPath(Path.Combine(system, "blobs"));
            CheckPath(Path.Combine(system, manifest));
            if (String.Equals(Path.GetFullPath(models).TrimEnd('\\'), system, StringComparison.OrdinalIgnoreCase))
                throw new IOException(Ui.Text("Папки встроенных и системных моделей совпадают.", "Built-in and system models share a folder."));
            CheckPath(Path.Combine(models, manifest));
            CheckPath(Path.Combine(models, "blobs"));
        }

        static IEnumerable<string> Manifests(string directory)
        {
            CheckPath(directory);
            foreach (var file in Directory.GetFiles(directory)) {
                CheckPath(file);
                yield return file;
            }
            foreach (var sub in Directory.GetDirectories(directory))
                foreach (var file in Manifests(sub)) yield return file;
        }

        // Unknown or incomplete manifests must never cause shared layers to be removed.
        HashSet<string> ExclusiveLayers()
        {
            var old = ModelLayers(models, manifest, false);
            var result = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (old == null) return result;
            foreach (var layer in old) result.Add(Blob(models, layer));
            foreach (var file in Manifests(Path.Combine(models, "manifests"))) {
                if (String.Equals(file, Path.Combine(models, manifest), StringComparison.OrdinalIgnoreCase)) continue;
                var other = ModelLayers(models, file, false);
                if (other == null) { result.Clear(); break; }
                foreach (var layer in other) result.Remove(Blob(models, layer));
            }
            foreach (var file in result) CheckPath(file);
            return result;
        }

        public void Remove()
        {
            CheckStore();
            var unused = ExclusiveLayers();
            File.Delete(Path.Combine(models, manifest));
            foreach (var file in unused) File.Delete(file);
        }

        void PublishManifest(string source)
        {
            var target = Path.Combine(models, manifest);
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            var pending = Path.Combine(home, ".manifest-" + Guid.NewGuid().ToString("N"));
            try {
                File.Copy(Path.Combine(source, manifest), pending);
                if (File.Exists(target)) File.Replace(pending, target, null);
                else File.Move(pending, target);
            } finally { File.Delete(pending); }
        }

        // Pull into an empty store first. Ollama would otherwise reuse existing blobs.
        public void ReplaceFrom(string staged)
        {
            CheckStore();
            var fresh = ModelLayers(staged, manifest);
            if (fresh == null) throw new InvalidDataException(Ui.Text("Загрузка модели не завершена.", "Incomplete model download."));
            var unused = ExclusiveLayers();
            Directory.CreateDirectory(Path.Combine(models, "blobs"));
            var newFiles = new List<string>();
            try {
                foreach (var layer in fresh.GroupBy(x => x.digest).Select(g => g.First())) {
                    var target = Blob(models, layer);
                    CheckPath(target);
                    unused.Remove(target);
                    if (File.Exists(target)) File.Replace(Blob(staged, layer), target, null);
                    else {
                        File.Move(Blob(staged, layer), target);
                        newFiles.Add(target);
                    }
                }
                PublishManifest(staged);
            } catch {
                foreach (var file in newFiles) File.Delete(file);
                throw;
            }
            foreach (var file in unused) File.Delete(file);
        }

        static IEnumerable<string> EngineFiles(string dir)
        {
            yield return Path.Combine(dir, "ollama.exe");
            foreach (var file in LibraryFiles(Path.Combine(dir, "lib", "ollama"))) yield return file;
        }

        static IEnumerable<string> LibraryFiles(string dir)
        {
            if ((File.GetAttributes(dir) & FileAttributes.ReparsePoint) != 0)
                throw new IOException(Ui.Text("Нельзя копировать ссылку на папку Ollama.", "Cannot copy an Ollama directory link."));
            foreach (var file in Directory.GetFiles(dir))
                if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) == 0) yield return file;
            foreach (var sub in Directory.GetDirectories(dir))
                foreach (var file in LibraryFiles(sub)) yield return file;
        }

        static void Transfer(Stream input, string dest, string hash, CancellationToken token, Action<int> advance)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(dest));
            using (var output = new FileStream(dest, FileMode.CreateNew, FileAccess.Write))
            using (var sha = hash == null ? null : SHA256.Create()) {
                var buffer = new byte[256 * 1024];
                int n;
                while ((n = input.Read(buffer, 0, buffer.Length)) > 0) {
                    token.ThrowIfCancellationRequested();
                    output.Write(buffer, 0, n);
                    if (sha != null) sha.TransformBlock(buffer, 0, n, null, 0);
                    advance(n);
                }
                if (sha != null) {
                    sha.TransformFinalBlock(buffer, 0, 0);
                    if (!BitConverter.ToString(sha.Hash).Replace("-", "").Equals(hash, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException(Ui.Text("Файл не прошёл проверку SHA-256.", "SHA-256 verification failed."));
                }
            }
        }

        // Publish the executable and manifest only after their dependencies are complete.
        public void Prepare(CancellationToken token, Action<string,int> report)
        {
            if (!NeedEngine && !NeedModel) return;
            CheckStore();
            if (Free < Space) throw new IOException(Ui.Text("Недостаточно места для локального ИИ.", "Insufficient space for local AI."));
            var temp = Path.Combine(home, Path.GetRandomFileName());
            Directory.CreateDirectory(temp);
            try {
                if (NeedEngine) {
                    string stage = Path.Combine(temp, "engine");
                    if (sourceEngine != null) {
                        var root = sourceEngine.TrimEnd('\\') + "\\";
                        var files = EngineFiles(root).ToArray();
                        long total = files.Sum(f => new FileInfo(f).Length), done = 0;
                        foreach (var file in files) {
                            token.ThrowIfCancellationRequested();
                            string dest = Path.Combine(stage, file.Substring(root.Length));
                            Directory.CreateDirectory(Path.GetDirectoryName(dest));
                            File.Copy(file, dest);
                            done += new FileInfo(dest).Length;
                            report(Ui.Text("Копируем движок Ollama", "Copying Ollama"), (int)(done * 100 / total));
                        }
                    } else {
                        var zip = Path.Combine(temp, "engine.zip");
                        long done = 0;
                        report(Ui.Text("Загружаем движок Ollama", "Downloading Ollama"), 0);
                        System.Net.ServicePointManager.SecurityProtocol = System.Net.SecurityProtocolType.Tls12;
                        using (var web = new HttpClient())
                        using (var response = web.GetAsync(Archive, HttpCompletionOption.ResponseHeadersRead, token).GetAwaiter().GetResult())
                        using (token.Register(response.Dispose))
                        using (var input = response.EnsureSuccessStatusCode().Content.ReadAsStreamAsync().GetAwaiter().GetResult()) {
                            Transfer(input, zip, ArchiveHash, token, n => {
                                done += n;
                                report(Ui.Text("Загружаем движок Ollama", "Downloading Ollama"), (int)(done * 100 / ArchiveBytes));
                            });
                        }
                        report(Ui.Text("Распаковываем движок", "Extracting engine"), -1);
                        ZipFile.ExtractToDirectory(zip, stage);
                        File.Delete(zip);
                    }
                    token.ThrowIfCancellationRequested();
                    if (!EngineExists(stage)) throw new IOException(Ui.Text("В установочном пакете нет движка Ollama.", "Ollama missing from package."));
                    if (Directory.Exists(engine)) Directory.Move(engine, engine + ".old-" + Guid.NewGuid().ToString("N"));
                    Directory.Move(stage, engine);
                }
                if (layers != null) {
                    long done = 0, total = layers.Sum(x => x.size);
                    var copy = Path.Combine(temp, "models");
                    foreach (var layer in layers.GroupBy(x => x.digest).Select(g => g.First())) {
                        var tmp = Blob(copy, layer);
                        using (var input = File.OpenRead(Blob(sourceModels, layer)))
                            Transfer(input, tmp, layer.digest.Substring(7), token, n => {
                                done += n;
                                report(Ui.Text("Копируем и проверяем ", "Copying and verifying ") + AiChoice.Label(tag), (int)(done * 100 / total));
                            });
                    }
                    token.ThrowIfCancellationRequested();
                    Directory.CreateDirectory(Path.GetDirectoryName(Path.Combine(copy, manifest)));
                    File.Copy(Path.Combine(sourceModels, manifest), Path.Combine(copy, manifest));
                    ReplaceFrom(copy);
                    if (ModelLayers(models, manifest) == null) throw new IOException(Ui.Text("Не удалось проверить локальную копию Qwen.", "Could not verify local Qwen copy."));
                }
            } finally {
                if (Directory.Exists(temp)) Directory.Delete(temp, true);
            }
        }
    }
}
