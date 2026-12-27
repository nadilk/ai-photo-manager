using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace PhotoManager
{
    // Only versioned stable releases of this repository. Neither a browser
    // request nor a release description supplies a command, path or URL.
    sealed class Updates
    {
        internal const string PublicKey = "<RSAKeyValue><Modulus>uxGvSLAtOyVHvuI3XdvO6mHzNAZAVfHnkry5UFxeOCz/HLWWznSsJAJdM1xjfLqBmly2wAtVNubeQWStGH6A61eD8kyT59w9Uyzp9Te7xMh/lC7CQX7f9ee2CERoDkBRo5MOdeUdky2YwkunaS9/XMYCpPplwW0zkqSh/IQJmtg6Gqs54QmatKhy82JWMQcDHUXCVOo7GuEJjz75d3bHUz1DvMWcQyFVATsO+vFzWcOw2ER0nq8Yy7wV4ZakKD67N98Kx3YHCDldDpRwBH/vWaxxlJsLCkmRt/7TNXS1PKFPJyZkCJ4OcrfOM4U8MnC+CXGgEG3drcyTUS0hNa4Ge+rI3MxhiXz8LgaGFdKpjLm/Z4sJBS2bMlZbdryD7cuRb0DetczfrdklM+mXl1NAxu+iRCQoZPMOoLf+wpT2NaBuWan+vav261kguVo8g/CJMRQ3lQhxsUJa3rPIoQnBsywYTd4F+FkdkILbAIaIiQsCokHWa5H4lMHlbCLpEjXl</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>";
        const string Api = "https://api.github.com/repos/nadilk/ai-photo-manager/releases/latest";
        const string Files = "https://github.com/nadilk/ai-photo-manager/releases/download/";
        const string Setup = "AI-Photo-Manager-Setup.exe";
        const string Signature = "update.sig";
        public string Tag { get; private set; }
        public long Size { get; private set; }
        string digest;
        public class Asset {
            public string name {get;set;}
            public string digest {get;set;}
            public long size {get;set;}
        }
        public class Release {
            public string tag_name {get;set;}
            public bool prerelease {get;set;}
            public bool draft {get;set;}
            public Asset[] assets {get;set;}
        }

        internal static Updates Parse(string json, Version installed)
        {
            var release = new JavaScriptSerializer().Deserialize<Release>(json);
            Version version;
            string tag = release.tag_name;
            if (release.draft || release.prerelease ||
                !Regex.IsMatch(tag ?? "", @"\Av(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\z") ||
                !Version.TryParse(tag.Substring(1), out version) || version <= installed) return null;
            var setup = release.assets.Single(a => a.name == Setup);
            if (setup.size <= 0 || setup.size > 1024L*1024*1024 ||
                !Regex.IsMatch(setup.digest ?? "", @"\Asha256:[a-f0-9]{64}\z") ||
                !release.assets.Any(a => a.name == Signature && a.size == 384))
                throw new InvalidDataException();
            return new Updates { Tag = tag, Size = setup.size, digest = setup.digest.Substring(7) };
        }

        static HttpClient Client()
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var client = new HttpClient(new HttpClientHandler { UseCookies = false }) {
                Timeout = TimeSpan.FromSeconds(25), MaxResponseContentBufferSize = 512 * 1024
            };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("AI-Photo-Manager");
            return client;
        }

        internal void Verify(byte[] signature)
        {
            byte[] content = Encoding.ASCII.GetBytes("AI Photo Manager\n" + Tag + "\n" + Setup + "\n" + digest + "\n");
            using (var rsa = new RSACng()) {
                rsa.FromXmlString(PublicKey);
                if (!rsa.VerifyData(content, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
                    throw new InvalidDataException();
            }
        }

        public static async Task<Updates> Check(Version current)
        {
            using (var client = Client()) {
                var next = Parse(await client.GetStringAsync(Api).ConfigureAwait(false), current);
                if (next != null)
                    next.Verify(await client.GetByteArrayAsync(Files + next.Tag + "/" + Signature).ConfigureAwait(false));
                return next;
            }
        }

        internal void CheckFile(Stream stream)
        {
            using (var sha = SHA256.Create()) {
                if (stream.Length != Size ||
                    BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant() != digest)
                    throw new InvalidDataException();
            }
        }

        public static readonly string Folder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AI Photo Manager", "Updates");

        public static void CleanPrevious()
        {
            try {
                if (!Directory.Exists(Folder)) return;
                foreach (var path in Directory.GetFiles(Folder, "apm-*.exe")) {
                    if (!Regex.IsMatch(Path.GetFileName(path), @"^apm-[0-9a-f]{32}\.exe$")) continue;
                    try { File.Delete(path); } catch (IOException) { }
                }
            } catch (UnauthorizedAccessException) { }
              catch (IOException) { }
        }

        public async Task<string> Download(CancellationToken token)
        {
            Directory.CreateDirectory(Folder);
            string path = Path.Combine(Folder, "apm-" + Guid.NewGuid().ToString("N") + ".exe");
            using (var client = Client())
            using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(token)) {
                deadline.CancelAfter(TimeSpan.FromMinutes(15));
                using (var response = await client.GetAsync(Files + Tag + "/" + Setup,
                    HttpCompletionOption.ResponseHeadersRead, deadline.Token).ConfigureAwait(false)) {
                    response.EnsureSuccessStatusCode();
                    if (response.Content.Headers.ContentLength != Size) throw new InvalidDataException();
                    try {
                        using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 81920, true)) {
                            byte[] buffer = new byte[81920];
                            int count;
                            while ((count = await input.ReadAsync(buffer, 0, buffer.Length, deadline.Token).ConfigureAwait(false)) > 0) {
                                if (file.Position + count > Size) throw new InvalidDataException();
                                await file.WriteAsync(buffer, 0, count, deadline.Token).ConfigureAwait(false);
                            }
                            file.Position = 0;
                            CheckFile(file);
                        }
                        return path;
                    } catch {
                        File.Delete(path);
                        throw;
                    }
                }
            }
        }
    }
}
