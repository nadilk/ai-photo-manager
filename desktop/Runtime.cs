using System;
using System.Diagnostics;
using System.IO;
using System.Net.NetworkInformation;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;
using System.Threading;
using System.Threading.Tasks;

namespace PhotoManager
{
    // A private job also closes owned FFmpeg and model runners if the tray crashes.
    sealed class Runtime : IDisposable
    {
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool SetInformationJobObject(IntPtr job, int type, IntPtr info, uint size);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr handle);

        readonly string home = AppDomain.CurrentDomain.BaseDirectory;
        public readonly string AiFolder = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "ai");

        readonly string data;
        readonly IntPtr job;
        readonly object logLock = new object();
        Process server;
        ModelSession session;
        readonly System.Collections.Concurrent.ConcurrentQueue<string> commands =
            new System.Collections.Concurrent.ConcurrentQueue<string>();
        public bool TakeCommand(out string command) { return commands.TryDequeue(out command); }
        public void Navigate(string hash)
        {
            if (Active) server.StandardInput.WriteLine("OPEN " + hash);
        }
        public void SendSettings(object state)
        {
            var json = new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(state);
            try {
                if (Active) server.StandardInput.WriteLine("SETTINGS " + Convert.ToBase64String(Encoding.UTF8.GetBytes(json)));
            } catch (IOException e) { Log(e.Message); }
            catch (InvalidOperationException e) { Log(e.Message); }
        }
        public AiChoice Choice { get { return session.Choice; } }

        // Give each model server its own job. Switching releases only the previous GPU runner.
        sealed class ModelSession : IDisposable
        {
            public readonly string Host, Models;
            public readonly AiChoice Choice;
            public readonly IntPtr Job = NewJob();
            public Process Child;
            public ModelSession(AiChoice choice, string models = null) {
                Models = models ?? choice.Models;
                Choice = choice;
                var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
                listener.Start();
                try { Host = "127.0.0.1:" + ((System.Net.IPEndPoint)listener.LocalEndpoint).Port; }
                finally { listener.Stop(); }
            }
            public void Dispose() {
                CloseHandle(Job);
                if (Child != null) {
                    Child.WaitForExit(5000);
                    Child.Dispose();
                }
            }
        }

        public bool Active { get { return server != null && !server.HasExited; } }
        public static bool Listening(int port)
        {
            return IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Any(x =>
                x.Port == port && (x.Address.Equals(System.Net.IPAddress.Loopback) ||
                                   x.Address.Equals(System.Net.IPAddress.Any)));
        }

        public Runtime()
        {
            data = (string)Registry.GetValue(@"HKEY_CURRENT_USER\Software\AI Photo Manager", "DataDir", null);
            if (String.IsNullOrWhiteSpace(data))
                data = Path.Combine(home, "data");
            Directory.CreateDirectory(data);
            job = NewJob();
            session = new ModelSession(AiChoice.Current(AiFolder));
        }

        static IntPtr NewJob()
        {
            var handle = CreateJobObject(IntPtr.Zero, null);
            // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, x64. LimitFlags follows the two Int64 times.
            const int size = 144;
            var info = Marshal.AllocHGlobal(size);
            try {
                Marshal.Copy(new byte[size], 0, info, size);
                Marshal.WriteInt32(info, 16, 0x2000); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                if (handle == IntPtr.Zero || !SetInformationJobObject(handle, 9, info, size))
                    throw new System.ComponentModel.Win32Exception();
                return handle;
            } catch { if (handle != IntPtr.Zero) CloseHandle(handle); throw; }
            finally { Marshal.FreeHGlobal(info); }
        }

        public void Log(string text)
        {
            if (String.IsNullOrEmpty(text)) return;
            lock (logLock) {
                try {
                    var file = Path.Combine(data, "desktop.log");
                    if (File.Exists(file) && new FileInfo(file).Length > 1048576) File.WriteAllText(file, "");
                    File.AppendAllText(file, DateTime.Now.ToString("s") + " " + text + Environment.NewLine);
                } catch (IOException) {}
            }
        }

        Process Spawn(string file, string args, ModelSession model)
        {
            var info = new ProcessStartInfo(file, args) {
                WorkingDirectory = home, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardError = true, RedirectStandardOutput = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            var env = info.EnvironmentVariables;
            if (model != null) {
                info.WorkingDirectory = Path.GetDirectoryName(file);
                env["OLLAMA_HOST"] = model.Host;
                env["OLLAMA_MODELS"] = model.Models;
                env["OLLAMA_NOPRUNE"] = "1";
                env.Remove("OLLAMA_ORIGINS");
                env["OLLAMA_NO_CLOUD"] = "1";
                env["OLLAMA_NUM_PARALLEL"] = "1";
                env["OLLAMA_MAX_LOADED_MODELS"] = "1";
            } else {
                env["PHOTO_DESKTOP"] = "1";
                env["PHOTO_DATA_DIR"] = data;
                env["PHOTO_RESOURCES_DIR"] = Path.Combine(home, "resources");
                env["PHOTO_OLLAMA_URL"] = "http://" + session.Host;
                env["PHOTO_AI_PROFILE"] = Choice.Id;
                env["PORT"] = "4318";
            }
            var p = new Process { StartInfo = info };
            p.OutputDataReceived += (s,e) => {
                if (model != null) return;
                if (e.Data != null && e.Data.StartsWith("APM_SETTINGS ", StringComparison.Ordinal))
                    commands.Enqueue(e.Data.Substring("APM_SETTINGS ".Length));
                else Log(e.Data);
            };
            p.ErrorDataReceived += (s,e) => {
                if (model == null || (e.Data != null && e.Data.Contains("level=ERROR"))) Log(e.Data);
            };
            p.Start();
            if (!AssignProcessToJobObject(model == null ? job : model.Job, p.Handle)) {
                var error = new System.ComponentModel.Win32Exception();
                if (!p.HasExited) p.Kill();
                throw error;
            }
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            return p;
        }

        public void Start()
        {
            if (Listening(4318)) throw new Exception(Ui.Text("Порт 4318 занят. Закройте ранее запущенный сервер.", "Port 4318 is in use. Close the previous server."));
            EnsureModel();
            server = Spawn(Path.Combine(home, "node.exe"), "server/main.js", null);
        }

        void StartModel(ModelSession target)
        {
            if (target.Child != null && !target.Child.HasExited) return;
            if (!AiPlan.EngineExists(target.Choice.Engine)) return;
            if (target.Child != null) { target.Child.Dispose(); target.Child = null; }
            target.Child = Spawn(Path.Combine(target.Choice.Engine, "ollama.exe"), "serve", target);
        }

        public void EnsureModel()
        {
            try { StartModel(session); }
            catch (System.ComponentModel.Win32Exception ex) { Log(ex.Message); }
        }

        public async Task ManageEmbedded(AiChoice choice, AiPlan plan, bool download,
            CancellationToken token, Action<string,int> report)
        {
            if (!choice.Embedded) throw new InvalidOperationException("Expected a built-in model.");
            string stage = null;
            try {
                if (download) {
                    if (!plan.CanDownload) throw new IOException(Ui.Text("Недостаточно места на диске.", "Not enough disk space."));
                    stage = Path.Combine(AiFolder, ".download-" + Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(stage);
                    using (var temporary = new ModelSession(choice, stage)) {
                        StartModel(temporary);
                        if (temporary.Child == null) throw new IOException(Ui.Text("Движок Ollama не найден.", "Ollama engine not found."));
                        await AiSetup.Verify(temporary.Host, choice.Model, true, token, report);
                    }
                    if (!AiPlan.Installed(stage, choice.Model))
                        throw new IOException(Ui.Text("Загрузка модели не завершена.", "Incomplete model download."));
                }
                token.ThrowIfCancellationRequested();
                // Do not interrupt the active runner until the replacement is ready.
                bool restart = Choice.Id == choice.Id;
                if (restart) {
                    var old = session;
                    session = new ModelSession(choice);
                    old.Dispose();
                }
                try {
                    if (download) plan.ReplaceFrom(stage);
                    else plan.Remove();
                } finally {
                    if (restart) {
                        EnsureModel();
                        if (Active) server.StandardInput.WriteLine("AI " + choice.Id + " " + session.Host);
                    }
                }
            } finally {
                if (stage != null && Directory.Exists(stage)) Directory.Delete(stage, true);
            }
        }

        public async Task Activate(AiChoice choice, bool pull, CancellationToken token, Action<string,int> report)
        {
            var candidate = Choice.Id == choice.Id && Choice.Engine == choice.Engine ? session : new ModelSession(choice);
            try {
                StartModel(candidate);
                if (candidate.Child == null) throw new IOException(Ui.Text("Движок Ollama не найден.", "Ollama engine not found."));
                await AiSetup.Verify(candidate.Host, choice.Model, pull, token, report);
                token.ThrowIfCancellationRequested();
                choice.Save();
                if (candidate == session) {
                    if (Active) server.StandardInput.WriteLine("AI " + choice.Id + " " + candidate.Host);
                    return;
                }
                var previous = session;
                session = candidate;
                try {
                    if (Active) server.StandardInput.WriteLine("AI " + choice.Id + " " + candidate.Host);
                } finally { previous.Dispose(); }
            } finally { if (candidate != session) candidate.Dispose(); }
        }

        public void Dispose()
        {
            try {
                if (Active) {
                    server.StandardInput.Close();
                    server.WaitForExit(6000);
                }
            } catch (InvalidOperationException) {}
            finally {
                CloseHandle(job);
                if (server != null) server.Dispose();
                session.Dispose();
            }
        }
    }
}
