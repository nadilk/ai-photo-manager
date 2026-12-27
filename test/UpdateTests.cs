using System;
using System.IO;
using System.Text;
using PhotoManager;

class UpdateTests
{
    static void Main()
    {
        const string json = "{\"tag_name\":\"v3.0.0\",\"assets\":[{\"name\":\"update.sig\",\"size\":384},{\"name\":\"AI-Photo-Manager-Setup.exe\",\"size\":3,\"digest\":\"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\"}]}";
        var old = new Version(2,9,0);
        var release = Updates.Parse(json,old);
        if (release == null || Updates.Parse(json,new Version(3,0,0,0)) != null ||
            Updates.Parse(json,new Version(4,0,0)) != null ||
            Updates.Parse(json.Replace("3.0.0","3.0.0-rc"),old) != null ||
            Updates.Parse(json.Replace("3.0.0","3.0.0/extra"),old) != null ||
            Updates.Parse(json.Replace("\"assets\"", "\"draft\":true,\"assets\""),old) != null ||
            Updates.Parse(json.Replace("\"assets\"", "\"prerelease\":true,\"assets\""),old) != null)
            throw new Exception("Invalid release selection");
        release.CheckFile(new MemoryStream(Encoding.ASCII.GetBytes("abc")));
        Reject(() => release.CheckFile(new MemoryStream(Encoding.ASCII.GetBytes("xyz"))));
        Reject(() => release.CheckFile(new MemoryStream(Encoding.ASCII.GetBytes("ab"))));
        Reject(() => release.Verify(new byte[384]));
        Reject(() => Updates.Parse(json.Replace("sha256:", "sha1:"), old));
        Reject(() => Updates.Parse(json.Replace("update.sig", "other"), old));
    }

    static void Reject(Action action)
    {
        try { action(); }
        catch (InvalidDataException) { return; }
        throw new Exception("Invalid release accepted");
    }
}
