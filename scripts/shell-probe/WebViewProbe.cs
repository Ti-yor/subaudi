using System;
using System.Diagnostics;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Web.WebView2.Wpf;
using Microsoft.Web.WebView2.Core;

class Probe {
  [STAThread] static void Main() {
    var app = new Application();
    var view = new WebView2();
    var win = new Window { Width = 980, Height = 800, Content = view, Title = "Subaudi • WebView2 PDF probe" };
    win.Loaded += async delegate {
      try {
        var dir = AppDomain.CurrentDomain.BaseDirectory;
        var env = await CoreWebView2Environment.CreateAsync(null, dir + "profile");
        await view.EnsureCoreWebView2Async(env);
        var core = view.CoreWebView2;
        core.SetVirtualHostNameToFolderMapping("probe.example", dir + "web", CoreWebView2HostResourceAccessKind.DenyCors);
        core.WebMessageReceived += async (sender, args) => {
          Console.WriteLine(args.TryGetWebMessageAsString());
          await Task.Delay(1500);
          long sum = Process.GetCurrentProcess().WorkingSet64;
          foreach (var p in env.GetProcessInfos()) {
            try { using (var process = Process.GetProcessById(p.ProcessId)) sum += process.WorkingSet64; }
            catch (ArgumentException) {}
          }
          Console.WriteLine(sum / 1048576);
          win.Close();
        };
        core.Navigate("https://probe.example/index.html");
      } catch(Exception e) { Console.Error.WriteLine(e); app.Shutdown(1); }
    };
    app.Run(win);
  }
}