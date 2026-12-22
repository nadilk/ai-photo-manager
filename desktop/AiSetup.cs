using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace PhotoManager
{
    sealed class AiSetup : Form
    {
        static AiSetup current;
        readonly Runtime runtime;
        readonly bool installer;
        readonly Label title = new Label { AutoSize = false };
        readonly Label detail = new Label { AutoSize = false };
        readonly ComboBox choices = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList };
        readonly Button proceed = new Button { Text = Ui.Text("Подключить ИИ", "Connect AI") };
        readonly Button skip = new Button { Text = Ui.Text("Позже", "Later") };
        readonly ProgressBar bar = new ProgressBar();
        readonly CancellationTokenSource cancel = new CancellationTokenSource();
        AiPlan plan;
        AiPlan[] plans;
        bool busy, retry, downloadOnly;
        int lastPercent = -2;
        string lastStage;

        public static void ShowSetup(Runtime runtime, bool installer)
        {
            if (current != null) { current.Activate(); return; }
            using (var gate = new Mutex(false, @"Local\AIPhotoManager-AiSetup")) {
                bool acquired;
                try { acquired = gate.WaitOne(0); }
                catch (AbandonedMutexException) { acquired = true; }
                if (!acquired) return;
                try { using (var form = new AiSetup(runtime, installer)) { current = form; form.ShowDialog(); } }
                finally { current = null; gate.ReleaseMutex(); }
            }
        }

        AiSetup(Runtime runtime, bool installer)
        {
            this.runtime = runtime;
            this.installer = installer;
            Text = Ui.Text("AI Photo Manager  ·  Настройки ИИ", "AI Photo Manager  ·  AI settings");
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 10);
            BackColor = Color.White;
            ForeColor = Color.FromArgb(30, 40, 56);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            MaximizeBox = MinimizeBox = false;
            ClientSize = new Size(580, 370);
            title.Font = new Font("Segoe UI", 15, FontStyle.Bold);
            title.SetBounds(24, 22, 532, 37);
            choices.SetBounds(26, 68, 528, 32);
            detail.SetBounds(26, 113, 528, 156);
            bar.SetBounds(26, 276, 528, 7);
            skip.SetBounds(218, 305, 128, 40);
            proceed.SetBounds(356, 305, 198, 40);
            proceed.FlatStyle = FlatStyle.Flat;
            proceed.FlatAppearance.BorderSize = 0;
            proceed.ForeColor = Color.White;
            proceed.BackColor = Color.FromArgb(42, 77, 186);
            Controls.AddRange(new Control[]{ title, choices, detail, bar, skip, proceed });
            choices.SelectedIndexChanged += (s,e) => { if (!busy && choices.SelectedItem != null) Describe(); };
            skip.Click += (s,e) => Close();
            proceed.Click += async (s,e) => await Run(!retry);
            Shown += async (s,e) => { TopMost = true; Activate(); TopMost = false; await Run(false); };
            FormClosing += (s,e) => {
                if (!busy) return;
                e.Cancel = true;
                skip.Enabled = false;
                cancel.Cancel();
                title.Text = Ui.Text("Останавливаем настройку…", "Stopping setup…");
            };
            FormClosed += (s,e) => cancel.Dispose();
        }

        void Progress(string stage, int value)
        {
            if (stage == lastStage && value == lastPercent) return;
            lastStage = stage;
            lastPercent = value;
            BeginInvoke((Action)(() => {
                if (!busy || cancel.IsCancellationRequested) return;
                title.Text = stage;
                detail.Text = (value < 0 ? "" : value + " %\n\n") +
                    Ui.Text("Фотографии остаются на этом компьютере. Настройку можно отменить и повторить из трея.", "Photos stay on this computer. You can cancel and retry from the system tray.");
                bar.Style = value < 0 ? ProgressBarStyle.Marquee : ProgressBarStyle.Continuous;
                bar.Value = Math.Min(100, Math.Max(0, value));
            }));
        }

        void Describe()
        {
            var selected = (AiChoice)choices.SelectedItem;
            plan = plans[choices.SelectedIndex];
            bool setup = selected.Embedded && (plan.NeedEngine || plan.NeedModel);
            retry = setup && plan.Space > plan.Free;
            title.Text = retry ? Ui.Text("Недостаточно места на диске", "Not enough disk space") :
                choices.Items.Count > 1 ? Ui.Text("Выберите модель для анализа", "Choose an analysis model") : Ui.Text("Анализ фото и видео", "Photo and video analysis");
            detail.Text = setup ? plan.Summary + "\n\n" + (retry ?
                Ui.Text("Освободите место или выберите другую модель.", "Free up space or choose another model.") :
                (choices.Items.Count == AiChoice.Tags.Length ? Ui.Text("Совместимых моделей в системе нет. ", "No compatible system models found. ") : "") +
                Ui.Text("У приложения будет своя копия. Настроить анализ можно и позже.", "The app keeps its own copy. You can set this up later.")) :
                (selected.Embedded ? Ui.Text("Движок и модель находятся в папке приложения. Системная Ollama не требуется.", "The engine and model stay in the app folder. System Ollama is optional.") :
                 Ui.Text("Используем установленную Ollama и её модель без копирования. Для работы они должны оставаться на компьютере.", "Using your installed Ollama and model in place. Keep both on this computer.")) +
                Ui.Text("\n\nФото и видео обрабатываются локально. Смена модели влияет только на следующие файлы. Готовые оценки сохраняются.", "\n\nPhoto and video analysis runs locally. Switching affects future files only. Existing scores stay intact.");
            proceed.Text = retry ? Ui.Text("Проверить снова", "Check again") : !setup ? Ui.Text("Использовать", "Use model") :
                plan.Download > 0 ? Ui.Text("Скачать и настроить", "Download and set up") : Ui.Text("Скопировать", "Copy");
            proceed.Visible = true;
            skip.Text = installer ? Ui.Text("Позже", "Later") : Ui.Text("Отмена", "Cancel");
        }

        async Task Run(bool approved)
        {
            if (busy) return;
            busy = true;
            choices.Enabled = false;
            proceed.Visible = false;
            skip.Text = Ui.Text("Отменить", "Cancel");
            bar.Visible = true;
            bar.Style = ProgressBarStyle.Marquee;
            title.Text = Ui.Text("Проверяем локальный ИИ…", "Checking local AI…");
            detail.Text = "";
            try {
                if (!approved) {
                    var previous = (AiChoice)choices.SelectedItem ?? runtime.Choice;
                    var options = await Task.Run(() => AiChoice.Available(runtime.AiFolder));
                    plans = await Task.Run(() => options.Select(x => x.Embedded
                        ? AiPlan.Inspect(runtime.AiFolder, downloadOnly, x.Model) : null).ToArray());
                    choices.Items.Clear();
                    choices.Items.AddRange(options);
                    choices.SelectedItem = options.FirstOrDefault(x => x.Id == previous.Id) ?? options[0];
                    Describe();
                    return;
                }
                var choice = (AiChoice)choices.SelectedItem;
                if (choice.Embedded) await Task.Run(() => plan.Prepare(cancel.Token, Progress));
                cancel.Token.ThrowIfCancellationRequested();
                await runtime.Activate(choice, choice.Embedded && plan.Pull, cancel.Token, Progress);
                title.Text = Ui.Text("Локальный ИИ готов", "Local AI is ready");
                detail.Text = choice.Name + Ui.Text(" доступна для анализа фото и видео.", " is ready for photo and video analysis.");
            } catch (Exception e) {
                if (!cancel.IsCancellationRequested) {
                    runtime.Log(e.ToString());
                    retry = true;
                    downloadOnly = approved && ((AiChoice)choices.SelectedItem).Embedded;
                    title.Text = Ui.Text("Не удалось настроить ИИ", "AI setup failed");
                    detail.Text = e.Message + Ui.Text("\n\nПовторите проверку или продолжите без ИИ. Настройка доступна из трея.", "\n\nRetry or continue without AI. Setup is available from the system tray.");
                    proceed.Text = Ui.Text("Проверить снова", "Check again");
                    proceed.Visible = true;
                }
            } finally {
                busy = false;
                bar.Visible = false;
                choices.Enabled = plans != null && proceed.Visible;
                if (!proceed.Visible) skip.Text = Ui.Text("Готово", "Done");
                if (cancel.IsCancellationRequested || !proceed.Visible) Close();
            }
        }

        sealed class Status {
            public string status { get; set; }
            public string error { get; set; }
            public string remote_model { get; set; }
            public string remote_host { get; set; }
            public string[] capabilities { get; set; }
            public long completed { get; set; }
            public long total { get; set; }
        }

        static async Task<HttpResponseMessage> Post(HttpClient client, string route, string model, CancellationToken token)
        {
            using (var body = new StringContent(new JavaScriptSerializer().Serialize(new { model }), Encoding.UTF8, "application/json"))
            using (var request = new HttpRequestMessage(HttpMethod.Post, route) { Content = body })
                return await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        }

        public static async Task Verify(string host, string model, bool pull, CancellationToken token, Action<string,int> report)
        {
            var json = new JavaScriptSerializer { MaxJsonLength = 8 * 1024 * 1024 };
            using (var client = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })) {
                client.BaseAddress = new Uri("http://" + host + "/");
                client.Timeout = TimeSpan.FromSeconds(30);
                report(Ui.Text("Проверяем движок Ollama", "Checking Ollama"), -1);
                for (int i = 0; ; ++i) {
                    token.ThrowIfCancellationRequested();
                    try {
                        using (var response = await client.GetAsync("api/version", token))
                            if (response.IsSuccessStatusCode) break;
                    } catch (HttpRequestException) {}
                    if (i >= 24) throw new IOException(Ui.Text("Движок Ollama не запустился.", "Ollama failed to start."));
                    await Task.Delay(400, token);
                }
                if (pull) {
                    report(Ui.Text("Загружаем ", "Downloading ") + AiChoice.Label(model), -1);
                    using (var response = await Post(client, "api/pull", model, token))
                    using (token.Register(response.Dispose))
                    using (var input = new StreamReader(await response.EnsureSuccessStatusCode().Content.ReadAsStreamAsync())) {
                        string line;
                        bool success = false;
                        while ((line = await input.ReadLineAsync()) != null) {
                            token.ThrowIfCancellationRequested();
                            var state = json.Deserialize<Status>(line);
                            if (!String.IsNullOrEmpty(state.error)) throw new IOException(state.error);
                            if (state.status == "success") { success = true; break; }
                            report(Ui.Text("Загружаем ", "Downloading ") + AiChoice.Label(model), state.total <= 0 ? -1 : (int)(state.completed * 100 / state.total));
                        }
                        if (!success) throw new IOException(Ui.Text("Загрузка модели прервалась.", "Model download interrupted."));
                    }
                }
                report(Ui.Text("Проверяем поддержку изображений", "Checking image support"), -1);
                using (var response = await Post(client, "api/show", model, token))
                using (token.Register(response.Dispose)) {
                    var result = json.Deserialize<Status>(await response.EnsureSuccessStatusCode().Content.ReadAsStringAsync());
                    if (result.capabilities == null || !result.capabilities.Contains("vision") ||
                        !String.IsNullOrEmpty(result.remote_model) || !String.IsNullOrEmpty(result.remote_host))
                        throw new IOException(Ui.Text("Нужна локальная модель Qwen с поддержкой изображений.", "Choose a local Qwen vision model."));
                }
            }
        }
    }
}
