using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

namespace PhotoManager
{
    // Only match browser chrome. Never type into a window or inspect the
    // current document, which could belong to an unrelated site.
    static class LibraryTab
    {
        const string Title = "AI Photo Manager · Библиотека";
        static bool Matches(string title) {
            foreach (var label in new[] { Title, "AI Photo Manager · Library" })
                if (title == label || title.StartsWith(label + " - ", StringComparison.Ordinal)
                    || title.StartsWith(label + " — ", StringComparison.Ordinal)) return true;
            return false;
        }
        delegate bool Visit(IntPtr handle, IntPtr state);
        [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr state);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr handle);
        [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr handle, int command);
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out int process);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)]
        static extern int GetClassName(IntPtr handle, StringBuilder name, int capacity);
        [DllImport("user32.dll", CharSet=CharSet.Unicode)]
        static extern int GetWindowText(IntPtr handle, StringBuilder name, int capacity);

        static bool Browser(IntPtr handle)
        {
            var name = new StringBuilder(80);
            GetClassName(handle, name, name.Capacity);
            if (name.ToString() != "Chrome_WidgetWin_1" && name.ToString() != "MozillaWindowClass")
                return false;
            // Electron windows can have the same class as Chromium.
            int pid;
            GetWindowThreadProcessId(handle, out pid);
            try {
                using (var process = Process.GetProcessById(pid)) {
                    switch (process.ProcessName.ToLowerInvariant()) {
                        case "chrome": case "msedge": case "firefox": case "brave":
                        case "vivaldi": case "opera": case "browser": return true;
                    }
                }
            } catch (ArgumentException) {}
            catch (InvalidOperationException) {}
            catch (System.ComponentModel.Win32Exception) {}
            return false;
        }

        static bool Selected(IntPtr handle)
        {
            var text = new StringBuilder(512);
            GetWindowText(handle, text, text.Capacity);
            string title = text.ToString();
            return Matches(title);
        }

        static bool SelectTab(IntPtr handle, CancellationToken token)
        {
            var root = AutomationElement.FromHandle(handle);
            var strip = root.FindFirst(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Tab));
            if (strip == null || token.IsCancellationRequested) return false;
            var tabs = strip.FindAll(TreeScope.Descendants,
                new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem));
            foreach (AutomationElement tab in tabs) {
                if (token.IsCancellationRequested) return false;
                string title = tab.Current.Name;
                if (!Matches(title)) continue;
                object pattern;
                if (!tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) continue;
                if (token.IsCancellationRequested) return false;
                ((SelectionItemPattern)pattern).Select();
                return true;
            }
            return false;
        }

        // Run UI Automation on a worker thread. A stalled browser must not
        // block the tray's message loop, progress reporting or shutdown.
        public static IntPtr Find(CancellationToken token)
        {
            var windows = new List<IntPtr>();
            EnumWindows((handle, state) => {
                if (IsWindowVisible(handle) && Browser(handle)) windows.Add(handle);
                return true;
            }, IntPtr.Zero);
            foreach (var handle in windows)
                if (Selected(handle)) return handle;
            foreach (var handle in windows) {
                if (token.IsCancellationRequested) break;
                try {
                    if (SelectTab(handle, token)) return handle;
                } catch (ElementNotAvailableException) {
                    // The window or tab was closed during enumeration.
                } catch (InvalidOperationException) {
                    // This browser doesn't support tab selection.
                } catch (COMException) {}
            }
            return IntPtr.Zero;
        }

        public static bool Activate(IntPtr handle)
        {
            if (handle == IntPtr.Zero || !IsWindowVisible(handle)) return false;
            if (IsIconic(handle)) ShowWindowAsync(handle, 9); // SW_RESTORE
            SetForegroundWindow(handle);
            return true;
        }
    }
}
