using System;
using System.Diagnostics;
using System.IO;
using System.Net.NetworkInformation;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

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
        readonly string data;
        readonly IntPtr job;
        readonly object logLock = new object();
        Process server, ollama;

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
                data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AI Photo Manager", "data");
            Directory.CreateDirectory(data);
            job = CreateJobObject(IntPtr.Zero, null);
            // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, x64. LimitFlags follows the two Int64 times.
            const int size = 144;
            var info = Marshal.AllocHGlobal(size);
            try {
                Marshal.Copy(new byte[size], 0, info, size);
                Marshal.WriteInt32(info, 16, 0x2000); // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, info, size))
                    throw new System.ComponentModel.Win32Exception();
            } finally { Marshal.FreeHGlobal(info); }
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

        Process Spawn(string file, string args, bool model)
        {
            var info = new ProcessStartInfo(file, args) {
                WorkingDirectory = home, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardError = true, RedirectStandardOutput = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            var env = info.EnvironmentVariables;
            if (model) {
                env["OLLAMA_HOST"] = "127.0.0.1:11435";
                env["OLLAMA_NO_CLOUD"] = "1";
                env["OLLAMA_NUM_PARALLEL"] = "1";
                env["OLLAMA_MAX_LOADED_MODELS"] = "1";
            } else {
                env["PHOTO_DESKTOP"] = "1";
                env["PHOTO_DATA_DIR"] = data;
                env["PHOTO_RESOURCES_DIR"] = Path.Combine(home, "resources");
                env["PHOTO_OLLAMA_URL"] = "http://127.0.0.1:11435";
                env["PORT"] = "4318";
            }
            var p = new Process { StartInfo = info };
            p.OutputDataReceived += (s,e) => { if (!model) Log(e.Data); };
            p.ErrorDataReceived += (s,e) => {
                if (!model || (e.Data != null && e.Data.Contains("level=ERROR"))) Log(e.Data);
            };
            p.Start();
            if (!AssignProcessToJobObject(job, p.Handle)) {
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
            if (Listening(4318)) throw new Exception("Порт 4318 занят. Закройте ранее запущенный сервер.");
            EnsureModel();
            server = Spawn(Path.Combine(home, "node.exe"), "server/main.js", false);
        }

        public void EnsureModel()
        {
            if ((ollama != null && !ollama.HasExited) || Listening(11435)) return;
            var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                    "Programs", "Ollama", "ollama.exe");
            try { ollama = Spawn(File.Exists(file) ? file : "ollama.exe", "serve", true); }
            catch (System.ComponentModel.Win32Exception ex) { Log(ex.Message); }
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
                if (ollama != null) ollama.Dispose();
            }
        }
    }
}
