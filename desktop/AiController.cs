using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;

namespace PhotoManager
{
    // Only the installer uses WinForms. During normal operation this runs
    // on the tray's UI thread and sends status to the existing server pipe.
    sealed class AiController : IDisposable
    {
        readonly Runtime runtime;
        CancellationTokenSource operation;
        string revision;
        AiPlan plan;
        AiChoice[] options;
        public AiController(Runtime runtime) { this.runtime = runtime; }

        public void Handle(string command)
        {
            if (command == "cancel") {
                if (operation != null) operation.Cancel();
                return;
            }
            if (operation != null) return;
            Run(command);
        }

        void Menu(string message, string error)
        {
            revision = Guid.NewGuid().ToString("N");
            var setup = plan != null && (plan.NeedEngine || plan.NeedModel);
            var choices = (options ?? new AiChoice[0]).Select(x => new {
                id = x.Id, name = x.Name, embedded = x.Embedded,
                setup = x.Embedded && setup,
                download = x.Embedded && setup ? plan.Download : 0L,
                summary = x.Embedded && setup ? plan.Summary : "",
                blocked = x.Embedded && setup && plan.Space > plan.Free
            }).ToArray();
            runtime.SendSettings(new { revision, choices, active = runtime.Choice.Id, message, error, busy = false });
        }

        async Task Inspect()
        {
            var current = await Task.Run(() => AiPlan.Inspect(runtime.AiFolder, false));
            options = await Task.Run(() => AiChoice.Available(runtime.AiFolder));
            plan = current;
        }

        async void Run(string command)
        {
            using (var job = new CancellationTokenSource()) {
                operation = job;
                var token = job.Token;
                string message = null, error = null;
                try {
                    if (command == "inspect") {
                        await Inspect();
                    } else {
                        var parts = command.Split(' ');
                        if (parts.Length != 3 || parts[0] != "apply" || revision != parts[1] || options == null)
                            throw new InvalidOperationException(Ui.Text("Обновите список моделей и повторите выбор.", "Refresh the models and select again."));
                        var choice = options.SingleOrDefault(x => x.Id == parts[2]);
                        if (choice == null) throw new InvalidOperationException(Ui.Text("Модель недоступна.", "Model unavailable."));
                        // Do not silently change a local copy to a network download.
                        // A different plan requires a new explicit choice.
                        var agreed = plan;
                        await Inspect();
                        token.ThrowIfCancellationRequested();
                        if (!options.Any(x => x.Id == choice.Id && x.Engine == choice.Engine) ||
                            (choice.Embedded && (agreed.NeedEngine != plan.NeedEngine ||
                            agreed.NeedModel != plan.NeedModel || agreed.Download != plan.Download ||
                            agreed.Space != plan.Space)))
                            throw new InvalidOperationException(Ui.Text("Список моделей изменился. Проверьте выбранный вариант.", "The list changed. Check your selection."));
                        var last = "";
                        Action<string,int> progress = (stage, percent) => {
                            string key = stage + percent;
                            if (last == key || token.IsCancellationRequested) return;
                            last = key;
                            runtime.SendSettings(new { busy = true, stage, percent });
                        };
                        if (choice.Embedded) await Task.Run(() => plan.Prepare(token, progress));
                        token.ThrowIfCancellationRequested();
                        await runtime.Activate(choice, choice.Embedded && plan.Pull, token, progress);
                        message = Ui.Text("Модель проверена и готова к работе", "Model verified and ready");
                        if (choice.Embedded && (plan.NeedEngine || plan.NeedModel)) await Inspect();
                    }
                } catch (Exception e) {
                    if (token.IsCancellationRequested) message = Ui.Text("Настройка отменена", "Setup canceled");
                    else { error = e.Message; runtime.Log(e.ToString()); }
                } finally {
                    operation = null;
                    Menu(message, error);
                }
            }
        }

        public void Dispose() { if (operation != null) operation.Cancel(); }
    }
}
