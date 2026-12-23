using System;
using System.IO;
using System.IO.Compression;
using System.Drawing;
using System.Diagnostics;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

sealed class CanvasLauncher : Form {
    const string Url = "http://127.0.0.1:8017/canvas/";
    static readonly string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OpticalCanvas");
    static readonly string ready = Path.Combine(home, "ready");
    readonly Label state = new Label();
    readonly Button open = new Button();
    readonly Button stop = new Button();
    readonly ProgressBar progress = new ProgressBar();
    readonly bool autoOpen;
    volatile bool closing;
    bool done;

    CanvasLauncher(bool auto) {
        autoOpen = auto;
        Text = "无限画布  |  Optical Canvas";
        Font = new Font("Microsoft YaHei UI", 10);
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = Color.White;
        ClientSize = new Size(470, 204);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        var title = new Label {Text="光学仿真  ·  无限画布", Font=new Font(Font.FontFamily,15,FontStyle.Bold), ForeColor=Color.FromArgb(18,52,75)};
        title.SetBounds(24,19,410,38);
        state.SetBounds(26,64,425,48);
        progress.SetBounds(26,116,418,6);
        progress.Style = ProgressBarStyle.Marquee;
        open.SetBounds(26,144,196,38);
        open.Text = "打开画布";
        open.Enabled = false;
        open.BackColor = Color.FromArgb(0,95,115);
        open.ForeColor = Color.White;
        open.FlatStyle = FlatStyle.Flat;
        open.Click += delegate { Browse(); };
        stop.SetBounds(248,144,196,38);
        stop.Text = "停止并退出";
        stop.Click += delegate { Close(); };
        Controls.AddRange(new Control[]{title,state,progress,open,stop});
        Shown += async delegate { await RunServer(); };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (done) return;
            e.Cancel = true;
            closing = true;
            open.Enabled = stop.Enabled = false;
            state.Text = "正在安全关闭服务，请稍候…";
        };
    }

    static void Browse() {
        try { Process.Start(new ProcessStartInfo(Url){UseShellExecute=true}); }
        catch { MessageBox.Show("请在浏览器中打开 " + Url); }
    }

    void Unpack(string name, string target) {
        if (File.Exists(Path.Combine(target, ".complete"))) return;
        var tmp = target + "-" + Guid.NewGuid().ToString("N").Substring(0,8);
        Directory.CreateDirectory(tmp);
        try {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using (var archive = new ZipArchive(stream,ZipArchiveMode.Read)) {
                foreach (var entry in archive.Entries) {
                    if (closing) return;
                    var file = Path.GetFullPath(Path.Combine(tmp,entry.FullName));
                    if (!file.StartsWith(tmp + @"\", StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
                    Directory.CreateDirectory(Path.GetDirectoryName(file));
                    entry.ExtractToFile(file);
                }
            }
            File.WriteAllText(Path.Combine(tmp, ".complete"), name);
            Directory.Move(tmp, target);
        } finally { if(Directory.Exists(tmp)) Directory.Delete(tmp,true); }
    }

    async Task RunServer() {
        Process server = null;
        try {
            Directory.CreateDirectory(home);
            File.Delete(ready);
            var python = Path.Combine(home,"py-__PYHASH__");
            var app = Path.Combine(home,"app-__APPHASH__");
            state.Text = "正在准备运行环境… 首次启动需要解压文件。";
            await Task.Run(delegate { Unpack("Python",python); if(!closing) Unpack("Canvas",app); });
            if (closing) { done = true; Close(); return; }
            state.Text = "正在加载 C++ 光学内核与本地服务…";
            var psi = new ProcessStartInfo(Path.Combine(python,"python.exe"),
                "-I -B -X utf8 \"" + Path.Combine(app,"run_canvas.py") + "\" --portable \"" + home + "\"");
            psi.WorkingDirectory = app;
            psi.UseShellExecute = false;
            psi.RedirectStandardInput = true;
            psi.CreateNoWindow = true;
            psi.EnvironmentVariables["PATH"] = python + ";" + Environment.SystemDirectory + ";" + Environment.GetEnvironmentVariable("SystemRoot");
            psi.EnvironmentVariables["MPLBACKEND"] = "Agg";
            psi.EnvironmentVariables["NUMBA_CACHE_DIR"] = Path.Combine(home,"numba");
            server = Process.Start(psi);
            var clock = Stopwatch.StartNew();
            while (!File.Exists(ready) && !closing) {
                if (server.HasExited) throw new Exception("启动失败，请检查端口 8017 是否被占用。");
                if (clock.Elapsed.TotalMinutes > 3) throw new TimeoutException("启动超时。");
                await Task.Delay(200);
            }
            if (!closing) {
                state.Text = "C++ 内核已加载，服务正在运行。可最小化此窗口。\n" + Url;
                progress.Style = ProgressBarStyle.Continuous;
                progress.Value = 100;
                open.Enabled = true;
                if(autoOpen) Browse();
                while (!closing && !server.HasExited) await Task.Delay(300);
                if (!closing && server.ExitCode != 0) throw new Exception("服务意外退出。");
            }
        } catch(Exception e) {
            MessageBox.Show(this,e.Message + "\n日志位置  " + Path.Combine(home,"server.log"),Text,MessageBoxButtons.OK,MessageBoxIcon.Error);
        }
        if (server != null && !server.HasExited) {
            server.StandardInput.Close();
            await Task.Run(() => server.WaitForExit());
        }
        done = true;
        Close();
    }

    [STAThread] static void Main(string[] args) {
        Application.EnableVisualStyles();
        bool first;
        using(var mutex = new Mutex(true,@"Local\OpticalCanvasNative8017",out first)) {
            if (!first) {
                if(File.Exists(ready)) Browse();
                else MessageBox.Show("画布正在启动，请稍候。");
                return;
            }
            Application.Run(new CanvasLauncher(Array.IndexOf(args,"--no-browser") < 0));
        }
    }
}
