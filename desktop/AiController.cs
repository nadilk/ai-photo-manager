using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace PhotoManager
{
    // The UI only sends a choice ID from a specific inspection, never a path or URL.
    sealed class AiController : IDisposable
    {
        readonly Runtime runtime;
        CancellationTokenSource operation;
        public bool Busy { get { return operation != null; } }
        string revision, cancelCommand;
        Dictionary<string,AiPlan> plans = new Dictionary<string,AiPlan>();
        AiChoice[] options = new AiChoice[0];
        public AiController(Runtime runtime) { this.runtime = runtime; }

        public void Handle(string command)
        {
            if (command.StartsWith("cancel ", StringComparison.Ordinal)) {
                if (operation != null && command == cancelCommand) operation.Cancel();
            } else if (operation == null) Run(command);
        }

        void Menu(string message, string error)
        {
            revision = Guid.NewGuid().ToString("N");
            var choices = options.Select(x => {
                var plan = x.Embedded ? plans[x.Id] : null;
                var setup = plan != null && (plan.NeedEngine || plan.NeedModel);
                return new {
                    id = x.Id, name = x.Name, embedded = x.Embedded,
                    setup, installed = plan != null && plan.Present,
                    size = AiChoice.Size(x.Model),
                    canDownload = plan != null && !plan.NeedEngine && plan.CanDownload,
                    download = setup ? plan.Download : 0L,
                    summary = setup ? plan.Summary : "",
                    blocked = setup && plan.Space > plan.Free
                };
            }).ToArray();
            runtime.SendSettings(new { revision, choices, active = runtime.Choice.Id, message, error, busy = false });
        }

        async Task Inspect()
        {
            var list = await Task.Run(() => AiChoice.Available(runtime.AiFolder));
            var current = await Task.Run(() => list.Where(x => x.Embedded).ToDictionary(x => x.Id,
                x => AiPlan.Inspect(runtime.AiFolder, false, x.Model)));
            options = list;
            plans = current;
        }

        static InvalidOperationException Changed()
        {
            return new InvalidOperationException(Ui.Text("Обновите список моделей и повторите выбор.", "Refresh the models and select again."));
        }

        async void Run(string command)
        {
            using (var heartbeat = new System.Windows.Forms.Timer { Interval = 30000 })
            using (var job = new CancellationTokenSource()) {
                heartbeat.Tick += (s, e) => runtime.SendSettings(new { busy = true, heartbeat = true });
                if (command != "inspect") heartbeat.Start();
                operation = job;
                var token = job.Token;
                string message = null, error = null;
                try {
                    if (command == "inspect") {
                        await Inspect();
                    } else {
                        var parts = command.Split(' ');
                        if (parts.Length != 3 || revision != parts[1]) throw Changed();
                        var action = parts[0];
                        var choice = options.SingleOrDefault(x => x.Id == parts[2]);
                        if (choice == null || (action != "apply" && action != "download" && action != "remove" && action != "redownload")) throw Changed();
                        if (action != "remove") cancelCommand = "cancel " + revision + " " + choice.Id;
                        var agreed = choice.Embedded ? plans[choice.Id] : null;
                        await Inspect();
                        token.ThrowIfCancellationRequested();
                        var plan = choice.Embedded ? plans[choice.Id] : null;
                        if (!options.Any(x => x.Id == choice.Id && x.Engine == choice.Engine && x.Models == choice.Models) ||
                            (plan != null && (agreed.NeedEngine != plan.NeedEngine ||
                            agreed.NeedModel != plan.NeedModel || agreed.Download != plan.Download ||
                            agreed.Space != plan.Space || agreed.Present != plan.Present))) throw Changed();

                        var last = "";
                        Action<string,int> progress = (stage, percent) => {
                            string key = stage + percent;
                            if (last == key || token.IsCancellationRequested) return;
                            last = key;
                            runtime.SendSettings(new { busy = true, stage, percent });
                        };
                        if (action == "apply") {
                            if (plan != null && (plan.NeedEngine || plan.NeedModel)) throw Changed();
                            await runtime.Activate(choice, false, token, progress);
                            message = Ui.Text("Модель проверена и готова к работе", "Model verified and ready");
                        } else if (action == "download") {
                            if (plan == null || !(plan.NeedEngine || plan.NeedModel)) throw Changed();
                            await Task.Run(() => plan.Prepare(token, progress));
                            token.ThrowIfCancellationRequested();
                            // Local copies have already been verified and published by Prepare.
                            // Pull missing weights into a temporary store without switching profiles.
                            if (plan.Pull) await runtime.ManageEmbedded(choice, plan, true, token, progress);
                            else if (runtime.Choice.Id == choice.Id) runtime.EnsureModel();
                            message = Ui.Text("Модель установлена", "Model installed");
                        } else {
                            bool download = action == "redownload";
                            if (plan == null || !plan.Present || (download && (plan.NeedEngine || !plan.CanDownload))) throw Changed();
                            await runtime.ManageEmbedded(choice, plan, download, token, progress);
                            message = download ? Ui.Text("Модель загружена заново", "Model downloaded again") :
                                Ui.Text("Встроенная модель удалена", "Built-in model removed");
                        }
                    }
                } catch (Exception e) {
                    if (token.IsCancellationRequested) message = Ui.Text("Настройка отменена", "Setup canceled");
                    else { error = e.Message; runtime.Log(e.ToString()); }
                }
                if (command != "inspect") {
                    try { await Inspect(); }
                    catch (Exception e) { options = new AiChoice[0]; error = e.Message; }
                }
                cancelCommand = null;
                operation = null;
                Menu(message, error);
            }
        }

        public void Dispose() { if (operation != null) operation.Cancel(); }
    }
}
