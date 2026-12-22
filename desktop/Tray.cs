using System;
using System.Diagnostics;
using System.Drawing;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("AI Photo Manager")]
[assembly: System.Reflection.AssemblyProduct("AI Photo Manager")]

namespace PhotoManager
{
    sealed class Tray : ApplicationContext
    {
        const string Name = "AI Photo Manager";
        static readonly string DisplayName = Name + " v" + typeof(Tray).Assembly.GetName().Version.ToString(3);
        static string OpenLabel { get { return Ui.Text("Открыть ", "Open ") + DisplayName; } }

        static string TrayTooltip(string status)
        {
            // .NET Framework NotifyIcon accepts at most 63 characters.
            string text = DisplayName + "\n" + status;
            return text.Length <= 63 ? text : text.Substring(0, 62) + "…";
        }
        const string Address = "http://127.0.0.1:4318/";
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string Prefix = @"Local\AIPhotoManager-4318-";
        readonly HttpClient api = new HttpClient(new HttpClientHandler { UseProxy = false }) {
            BaseAddress = new Uri(Address), Timeout = TimeSpan.FromSeconds(6)
        };
        readonly NotifyIcon icon;
        readonly ContextMenuStrip menu = new ContextMenuStrip();
        readonly ToolStripMenuItem progress = new ToolStripMenuItem(Ui.Text("Запуск…", "Starting…")) { Enabled = false };
        readonly ToolStripMenuItem pause = new ToolStripMenuItem(Ui.Text("Приостановить анализ", "Pause analysis")) { Enabled = false };
        readonly ToolStripMenuItem startup = new ToolStripMenuItem(Ui.Text("Запускать при входе в Windows", "Start at Windows sign-in"));
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 300 };
        readonly EventWaitHandle show, stop;
        readonly Runtime runtime;
        DateTime nextPoll = DateTime.MinValue;
        DateTime nextModelCheck = DateTime.MinValue;
        bool ready, busy, paused, closing, opening;
        string pendingPage;
        readonly AiController ai;

        sealed class State
        {
            public string language {get;set;}
            public int total {get;set;}
            public int analyzed {get;set;}
            public bool paused {get;set;}
            public string issue {get;set;}
            public int errors {get;set;}
            public int offline {get;set;}
            public Notice[] notifications {get;set;}
        }

        sealed class Notice
        {
            public string id {get;set;}
            public string title {get;set;}
            public string message {get;set;}
            public bool urgent {get;set;}
            public bool read {get;set;}
            public bool delivered {get;set;}
        }

        [STAThread]
        static int Main(string[] args)
        {
            if (Array.IndexOf(args, "--setup-ai") >= 0) {
                Application.EnableVisualStyles();
                using (var runtime = new Runtime()) {
                    // Preserve an already configured profile on upgrades.
                    var current = runtime.Choice;
                    if (Registry.GetValue(@"HKEY_CURRENT_USER\Software\AI Photo Manager", "AiProfile", null) == null ||
                        !AiPlan.EngineExists(current.Engine) || !AiPlan.Installed(current.Models, current.Model))
                        AiSetup.ShowSetup(runtime, true);
                }
                return 0;
            }
            bool background = Array.IndexOf(args, "--background") >= 0;
            bool quit = Array.IndexOf(args, "--exit") >= 0;
            bool first;
            using (var mutex = new Mutex(true, Prefix + "Instance", out first))
            using (var openEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Prefix + "Show"))
            using (var exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Prefix + "Exit")) {
                if (!first) {
                    if (quit) {
                        exitEvent.Set();
                        try { return mutex.WaitOne(15000) ? 0 : 1; }
                        catch (AbandonedMutexException) { return 0; }
                    }
                    if (!background) openEvent.Set();
                    return 0;
                }
                if (quit) return 0;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try {
                    using (var runtime = new Runtime()) {
                        runtime.Start();
                        using (var tray = new Tray(runtime, openEvent, exitEvent, !background))
                            Application.Run(tray);
                    }
                } catch (Exception e) {
                    MessageBox.Show(e.Message, Name, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return 1;
                } finally { mutex.ReleaseMutex(); }
                return 0;
            }
        }

        Tray(Runtime services, EventWaitHandle openEvent, EventWaitHandle exitEvent, bool launch)
        {
            runtime = services;
            show = openEvent;
            stop = exitEvent;
            ai = new AiController(runtime);
            pendingPage = launch ? "" : null;
            menu.ShowImageMargin = false;
            menu.ShowCheckMargin = true;
            var open = menu.Items.Add(OpenLabel, null, (s,e) => Open(""));
            open.Font = new Font(menu.Font, FontStyle.Bold);
            menu.Items.Add(Ui.Text("На разбор", "Review"), null, (s,e) => Open("#view=review"));
            menu.Items.Add(Ui.Text("На удаление", "Marked for removal"), null, (s,e) => Open("#view=discarded"));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(progress);
            menu.Items.Add(pause);
            menu.Items.Add(Ui.Text("Настройки ИИ", "AI settings"), null, (s,e) => Open("#view=settings"));
            pause.Click += async (s,e) => await ToggleAnalysis();
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(startup);
            menu.Opening += (s,e) => {
                startup.Checked = Registry.GetValue(@"HKEY_CURRENT_USER\" + RunKey, Name, null) != null;
                nextPoll = DateTime.MinValue;
            };
            startup.Click += (s,e) => {
                try {
                    using (var key = Registry.CurrentUser.CreateSubKey(RunKey)) {
                        if (startup.Checked) key.DeleteValue(Name, false);
                        else key.SetValue(Name, "\"" + Application.ExecutablePath + "\" --background");
                    }
                } catch (Exception ex) { Report(ex.Message); }
            };
            menu.Items.Add(Ui.Text("Выход и остановка сервера", "Quit and stop server"), null, (s,e) => ExitThread());
            icon = new NotifyIcon {
                Text = DisplayName, Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath),
                ContextMenuStrip = menu, Visible = true
            };
            icon.MouseClick += (s,e) => { if (e.Button == MouseButtons.Left) Open(""); };
            icon.BalloonTipClicked += (s,e) => Open("");
            timer.Tick += async (s,e) => {
                if (stop.WaitOne(0)) { ExitThread(); return; }
                string command;
                if (runtime.TakeCommand(out command)) ai.Handle(command);
                if (show.WaitOne(0)) Open("");
                if (busy || DateTime.UtcNow < nextPoll) return;
                if (!runtime.Active) {
                    progress.Text = Ui.Text("Сервер остановлен", "Server stopped");
                    ready = false;
                    pause.Enabled = false;
                    nextPoll = DateTime.UtcNow.AddSeconds(20);
                    try { runtime.Start(); } catch (Exception ex) { runtime.Log(ex.Message); }
                    return;
                }
                await Refresh();
            };
            timer.Start();
        }

        void Report(string message)
        {
            if (!closing) icon.ShowBalloonTip(4000, Name, message, ToolTipIcon.Warning);
        }

        async void Open(string hash)
        {
            if (!ready || !runtime.Active) { pendingPage = hash; nextPoll = DateTime.MinValue; return; }
            if (opening || closing) return;
            opening = true;
            try {
                using (var deadline = new CancellationTokenSource()) {
                    var token = deadline.Token;
                    var find = Task.Run(() => LibraryTab.Find(token));
                    var completed = await Task.WhenAny(find, Task.Delay(1800));
                    deadline.Cancel();
                    if (closing) return;
                    if (completed == find && find.Status == TaskStatus.RanToCompletion &&
                        LibraryTab.Activate(find.Result)) {
                        if (hash.Length > 0) runtime.Navigate(hash);
                        return;
                    }
                }
                Process.Start(new ProcessStartInfo(Address + hash) { UseShellExecute = true });
                await Task.Delay(900); // Coalesce double-clicks during browser startup.
            } catch (Exception e) { Report(e.Message); }
            finally { opening = false; }
        }

        async Task Refresh()
        {
            busy = true;
            try {
                var json = await api.GetStringAsync("api/status");
                if (closing) return;
                var state = new JavaScriptSerializer().Deserialize<State>(json);
                if (state.language != null && Ui.Language != state.language) {
                    Ui.Language = state.language;
                    menu.Items[0].Text = OpenLabel;
                    menu.Items[1].Text = Ui.Text("На разбор", "Review");
                    menu.Items[2].Text = Ui.Text("На удаление", "Marked for removal");
                    menu.Items[6].Text = Ui.Text("Настройки ИИ", "AI settings");
                    startup.Text = Ui.Text("Запускать при входе в Windows", "Start at Windows sign-in");
                    menu.Items[9].Text = Ui.Text("Выход и остановка сервера", "Quit and stop server");
                }
                ready = true;
                paused = state.paused;
                pause.Enabled = true;
                pause.Text = paused ? Ui.Text("Продолжить анализ", "Resume analysis") : Ui.Text("Приостановить анализ", "Pause analysis");
                string label = paused ? Ui.Text("Пауза", "Pause") : state.issue != null ? Ui.Text("Ожидание модели", "Waiting for model") : Ui.Text("Обработано", "Processed");
                progress.Text = String.Format("{0} · {1:N0} / {2:N0}", label, state.analyzed, state.total);
                icon.Text = TrayTooltip(progress.Text);
                if (state.issue != null && DateTime.UtcNow > nextModelCheck) {
                    runtime.EnsureModel();
                    nextModelCheck = DateTime.UtcNow.AddMinutes(1);
                }
                if (pendingPage != null) { var hash = pendingPage; pendingPage = null; Open(hash); }
                foreach (var item in state.notifications ?? new Notice[0]) {
                    if (!item.urgent || item.read || item.delivered) continue;
                    icon.ShowBalloonTip(6000, item.title, item.message, ToolTipIcon.Warning);
                    var ack = new JavaScriptSerializer().Serialize(new { action = "delivered", ids = new[]{item.id} });
                    using (var body = new StringContent(ack, Encoding.UTF8, "application/json"))
                    using (var response = await api.PostAsync("api/notifications", body)) response.EnsureSuccessStatusCode();
                }
            } catch (Exception ex) {
                if (closing) return;
                if (ready) runtime.Log(ex.Message);
                ready = false;
                pause.Enabled = false;
                progress.Text = Ui.Text("Подключение к серверу…", "Connecting to server…");
            } finally {
                nextPoll = DateTime.UtcNow.AddSeconds(ready ? 10 : 1);
                busy = false;
            }
        }

        async Task ToggleAnalysis()
        {
            pause.Enabled = false;
            try {
                var json = "{\"action\":\"" + (paused ? "resume" : "pause") + "\"}";
                using (var body = new StringContent(json, Encoding.UTF8, "application/json"))
                using (var result = await api.PostAsync("api/control", body)) result.EnsureSuccessStatusCode();
            } catch (Exception e) { Report(e.Message); }
            nextPoll = DateTime.MinValue;
        }

        protected override void ExitThreadCore()
        {
            closing = true;
            timer.Stop();
            icon.Visible = false;
            base.ExitThreadCore();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) {
                timer.Dispose();
                ai.Dispose();
                icon.Dispose();
                menu.Dispose();
                api.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
