using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

// The shell calls each item's sink inside one batch. Only a non-null
// destination in PostDeleteItem confirms that this file reached the bin.
[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellItem {}

[ComImport, Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileOperation {
    void Advise(); void Unadvise();
    void SetOperationFlags(uint flags);
    void SetProgressMessage(); void SetProgressDialog(); void SetProperties(); void SetOwnerWindow();
    void ApplyPropertiesToItem(); void ApplyPropertiesToItems(); void RenameItem(); void RenameItems();
    void MoveItem(); void MoveItems(); void CopyItem(); void CopyItems();
    void DeleteItem(IShellItem item, IProgressSink sink);
    void DeleteItems(); void NewItem();
    void PerformOperations();
}

[ComVisible(true), Guid("04B0F1A7-9490-44BC-96E1-4296A31252E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IProgressSink {
    void StartOperations(); void FinishOperations(int result);
    void PreRenameItem(uint flags, IntPtr item, IntPtr name);
    void PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr target);
    void PreMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
    void PostMoveItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr target);
    void PreCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name);
    void PostCopyItem(uint flags, IntPtr item, IntPtr folder, IntPtr name, int result, IntPtr target);
    [PreserveSig] int PreDeleteItem(uint flags, IntPtr item);
    void PostDeleteItem(uint flags, IntPtr item, int result, IntPtr target);
    void PreNewItem(uint flags, IntPtr folder, IntPtr name);
    void PostNewItem(uint flags, IntPtr folder, IntPtr name, IntPtr template, uint attributes, int result, IntPtr target);
    void UpdateProgress(uint total, uint done);
    void ResetTimer(); void PauseTimer(); void ResumeTimer();
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class Receipt : IProgressSink {
    readonly int index;
    readonly FileInfo file;
    readonly long size, modified;
    public Receipt(int i, string path, long bytes, long timestamp) {
        index = i; file = new FileInfo(path); size = bytes; modified = timestamp;
    }
    public int PreDeleteItem(uint flags, IntPtr item) {
        file.Refresh();
        if ((flags & 0x80) == 0 || !file.Exists || file.Length != size ||
            (file.LastWriteTimeUtc.Ticks - 621355968000000000L) / 10000 != modified)
            return unchecked((int)0x800704C7); // Cancel if recycling isn't available or the file changed.
        return 0;
    }
    public void PostDeleteItem(uint flags, IntPtr item, int result, IntPtr target) {
        if (result >= 0 && target != IntPtr.Zero) Console.WriteLine(index);
    }
    public void StartOperations() {} public void FinishOperations(int result) {}
    public void PreRenameItem(uint f, IntPtr a, IntPtr b) {}
    public void PostRenameItem(uint f, IntPtr a, IntPtr b, int r, IntPtr c) {}
    public void PreMoveItem(uint f, IntPtr a, IntPtr b, IntPtr c) {}
    public void PostMoveItem(uint f, IntPtr a, IntPtr b, IntPtr c, int r, IntPtr d) {}
    public void PreCopyItem(uint f, IntPtr a, IntPtr b, IntPtr c) {}
    public void PostCopyItem(uint f, IntPtr a, IntPtr b, IntPtr c, int r, IntPtr d) {}
    public void PreNewItem(uint f, IntPtr a, IntPtr b) {}
    public void PostNewItem(uint f, IntPtr a, IntPtr b, IntPtr c, uint attr, int r, IntPtr d) {}
    public void UpdateProgress(uint total, uint done) {}
    public void ResetTimer() {} public void PauseTimer() {} public void ResumeTimer() {}
}

class Recycle {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, PreserveSig=false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid,
        out IShellItem item);

    [STAThread]
    static int Main() {
        try {
            Console.InputEncoding = new UTF8Encoding(false, true);
            while (Batch()) Console.WriteLine("done");
            return 0;
        } catch { return 1; }
    }

    static bool Batch() {
        var op = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(
            new Guid("3AD05575-8857-4850-9277-11B85BDB8E09")));
        try {
            // Recycle, allow undo, suppress ordinary UI, retain permanent deletion warnings.
            op.SetOperationFlags(0x80000 | 0x40 | 0x400 | 4 | 0x10 | 0x4000);
            var iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
            int index = 0;
            string line;
            while ((line = Console.ReadLine()) != null && line.Length > 0) {
                string[] parts = line.Split('\t');
                if (index >= 32 || parts.Length != 3 || !File.Exists(parts[2])) throw new InvalidDataException();
                IShellItem item;
                SHCreateItemFromParsingName(parts[2], IntPtr.Zero, ref iid, out item);
                op.DeleteItem(item, new Receipt(index++, parts[2], long.Parse(parts[0]), long.Parse(parts[1])));
            }
            if (line == null || index == 0) return false;
            op.PerformOperations();
            return true;
        } finally { Marshal.FinalReleaseComObject(op); }
    }
}
