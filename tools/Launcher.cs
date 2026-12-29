using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using System.Text;

[assembly: AssemblyTitle("Asset Library 2")]
[assembly: AssemblyProduct("Asset Library 2")]
[assembly: AssemblyDescription("Standalone 3D asset library and verified working copies")]
[assembly: AssemblyVersion("2.0.0.5")]
[assembly: AssemblyFileVersion("2.0.0.5")]
[assembly: AssemblyInformationalVersion("2.0.0-preview.4.1")]

public static class StartLibrary {
    [STAThread]
    public static int Main(string[] args){
        try {
            var dir=AppDomain.CurrentDomain.BaseDirectory;
            if(File.Exists(Path.Combine(dir,".al2-update"))||File.Exists(Path.Combine(dir,".al2-setup.lock")))throw new IOException("Setup is active or was interrupted. Wait for it to finish or run Setup again and select Recover.");
            var app=Path.GetFullPath(Path.Combine(dir,"App"));
            var exe=Path.Combine(app,"Asset Library 2.exe");
            var service=Path.Combine(app,"resources","app","core","cli.cjs");
            if(!File.Exists(exe)||!File.Exists(service))throw new FileNotFoundException("The application files are incomplete. Keep the App folder next to the launcher. No library was opened.");
            var start=new ProcessStartInfo(exe){UseShellExecute=false,WorkingDirectory=app};
            foreach(var key in new string[]{"ELECTRON_RUN_AS_NODE","NODE_OPTIONS","NODE_PATH","ELECTRON_ENABLE_LOGGING","ELECTRON_ENABLE_STACK_DUMPING"})
                start.EnvironmentVariables.Remove(key);
#if CONSOLE
            start.EnvironmentVariables["ELECTRON_RUN_AS_NODE"]="1";
            start.EnvironmentVariables["AL2_CLI_CWD"]=Directory.GetCurrentDirectory();
            start.EnvironmentVariables["AL2_CLI_COUNT"]=args.Length.ToString();
            for(int i=0;i<args.Length;i++)start.EnvironmentVariables["AL2_CLI_"+i]=args[i];
            start.Arguments="\""+service+"\"";
            using(var child=Process.Start(start)){child.WaitForExit();return child.ExitCode;}
#else
            Process.Start(start);
            return 0;
#endif
        }catch(Exception e){
#if CONSOLE
            Console.Error.WriteLine("Asset Library 2: "+e.Message);
#else
            MessageBox.Show(e.Message,"Asset Library 2",MessageBoxButtons.OK,MessageBoxIcon.Warning);
#endif
            return 1;
        }
    }
}
