// Windows-only background processing. No network capability. Creates only the
// private worker profile, grants access only to a dedicated new runtime and a job.
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.ComponentModel;
using System.Diagnostics;
using System.Linq;
using System.Threading;
class WorkerHost {
    const string Container="AssetLibrary2.Conversion";
    [StructLayout(LayoutKind.Sequential)] struct SecurityCaps {public IntPtr app, caps;public uint count,reserved;}
    [StructLayout(LayoutKind.Sequential)] struct Start {
        public int cb; public IntPtr reserved,desktop,title;
        public int x,y,width,height,cols,rows,fill,flags;
        public short show,reserved2;public IntPtr r3,input,output,error,attributes;
    }
    [StructLayout(LayoutKind.Sequential)] struct Proc {public IntPtr process,thread;public int pid,tid;}
    [StructLayout(LayoutKind.Sequential)] struct JobLimits {
        public long processTime,jobTime;public uint flags;public UIntPtr wsMin,wsMax;
        public uint active;public UIntPtr affinity;public uint priority,scheduling;
        public ulong a,b,c,d,e,f;public UIntPtr processMemory,memory,peakProc,peakJob;
    }
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string description,string text,IntPtr caps,int count,out IntPtr sid);
    [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name,out IntPtr sid);
    [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr attrs,int count,int flags,ref IntPtr bytes);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr key,ref SecurityCaps value,IntPtr length,IntPtr old,IntPtr ret);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr ptr);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr sec,string n);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int info,ref JobLimits limits,int size);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr child);
    [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcessW(string exe,StringBuilder cmd,IntPtr sa,IntPtr ta,bool inherit,uint flags,IntPtr env,string pwd,ref Start start,out Proc result);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr h);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint ms);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr h,out uint exit);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr h,uint code);

    static void Require(bool good,string context){
        if(!good)throw new Win32Exception(Marshal.GetLastWin32Error(),context+": "+new Win32Exception(Marshal.GetLastWin32Error()).Message);
    }
    static string Location(string input){
        var d=new DirectoryInfo(Path.GetFullPath(input));
        for(var p=d;p!=null;p=p.Parent)if(!p.Exists||(p.Attributes&FileAttributes.ReparsePoint)!=0)throw new Exception("Invalid worker folder");
        return d.FullName;
    }
    static void Access(string dir,SecurityIdentifier sid,FileSystemRights rights){
        var p=new DirectoryInfo(Location(dir));var acl=p.GetAccessControl();
        foreach(FileSystemAccessRule item in acl.GetAccessRules(true,false,typeof(SecurityIdentifier))){
            if(item.IdentityReference.Equals(sid)&&item.AccessControlType==AccessControlType.Allow&&(item.FileSystemRights&rights)==rights)return;
        }
        acl.AddAccessRule(new FileSystemAccessRule(sid,rights,InheritanceFlags.ObjectInherit|InheritanceFlags.ContainerInherit,PropagationFlags.None,AccessControlType.Allow));
        p.SetAccessControl(acl);
    }
    static int Main(string[] args){
        try{return Launch(args);}catch(Exception e){Console.Error.WriteLine(e.Message);return 70;}
    }
    static int Launch(string[] args){
        if(args.Length!=2)throw new Exception("Expected a private job and the managed runtime.");
        string dir=Location(args[0]),runtime=Location(args[1]),exe=Path.Combine(runtime,"blender.exe");
        Guid unused;
        if(!Guid.TryParse(new DirectoryInfo(dir).Name,out unused)||new DirectoryInfo(dir).Parent.Name!="Staging"||!File.Exists(Path.Combine(dir,".job"))||
            !File.Exists(Path.Combine(runtime,".al2-worker-runtime"))||!File.Exists(exe))throw new Exception("Unmanaged task or Blender runtime");
        string input=Location(Path.Combine(dir,"input")),output=Location(Path.Combine(dir,"output")),script=Path.Combine(input,"task.py");
        if(!File.Exists(script))throw new Exception("Missing worker script.");
        IntPtr sid,job=IntPtr.Zero,attr=IntPtr.Zero,size=IntPtr.Zero;
        int hr=CreateAppContainerProfile(Container,"Asset Library 2 converter","Local, restricted 3D processing",IntPtr.Zero,0,out sid);
        if(hr==unchecked((int)0x800700B7))hr=DeriveAppContainerSidFromAppContainerName(Container,out sid);
        if(hr<0)Marshal.ThrowExceptionForHR(hr);
        var identity=new SecurityIdentifier(sid);
        Proc proc=new Proc();
        try{
            Access(runtime,identity,FileSystemRights.ReadAndExecute);
            Access(input,identity,FileSystemRights.ReadAndExecute);
            Access(output,identity,FileSystemRights.Modify);
            job=CreateJobObject(IntPtr.Zero,null);Require(job!=IntPtr.Zero,"Allocate process job");
            var limits=new JobLimits{flags=0x2000|0x200|0x8,active=3,memory=new UIntPtr(6UL*1024*1024*1024)};
            Require(SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(limits)),"Limit resources");
            InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
            attr=Marshal.AllocHGlobal(size);
            Require(InitializeProcThreadAttributeList(attr,1,0,ref size),"Prepare process policy");
            var sc=new SecurityCaps{app=sid};
            Require(UpdateProcThreadAttribute(attr,0,new IntPtr(0x20009),ref sc,new IntPtr(Marshal.SizeOf(sc)),IntPtr.Zero,IntPtr.Zero),"Set AppContainer");
            var allowed=new string[]{"SystemRoot","WINDIR","SystemDrive","NUMBER_OF_PROCESSORS","PROCESSOR_ARCHITECTURE","PROCESSOR_IDENTIFIER","ProgramFiles","CommonProgramFiles"};
            foreach(string k in Environment.GetEnvironmentVariables().Keys.Cast<string>().ToArray())
                if(!allowed.Contains(k,StringComparer.OrdinalIgnoreCase))Environment.SetEnvironmentVariable(k,null);
            string scratch=Path.Combine(output,"tmp");Directory.CreateDirectory(scratch);
            // Windows rewrites TMP and TEMP for an AppContainer beneath LOCALAPPDATA.
            Directory.CreateDirectory(Path.Combine(scratch,"Packages",Container.ToLowerInvariant(),"AC","Temp"));
            foreach(string k in new string[]{"TMP","TEMP","TMPDIR","APPDATA","LOCALAPPDATA","HOME","USERPROFILE","BLENDER_USER_CONFIG","BLENDER_USER_SCRIPTS","BLENDER_USER_DATAFILES","BLENDER_USER_EXTENSIONS"})
                Environment.SetEnvironmentVariable(k,scratch);
            Environment.SetEnvironmentVariable("PATH",runtime+";"+Environment.SystemDirectory);
            Environment.SetEnvironmentVariable("PYTHONDONTWRITEBYTECODE","1");
            Environment.SetEnvironmentVariable("PYTHONUTF8","1");
            string log=Path.Combine(output,"worker.log");
            using(var writer=new FileStream(log,FileMode.CreateNew,FileAccess.Write,FileShare.Read|FileShare.Inheritable))
            using(var reader=new FileStream(Path.Combine(dir,".job"),FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Inheritable)){
                var si=new Start{cb=Marshal.SizeOf(typeof(Start)),attributes=attr,flags=0x101,show=0,input=reader.SafeFileHandle.DangerousGetHandle(),output=writer.SafeFileHandle.DangerousGetHandle(),error=writer.SafeFileHandle.DangerousGetHandle()};
                var cmd=new StringBuilder("\""+exe+"\" -b --factory-startup --disable-autoexec -noaudio -t 4 --python-exit-code 1 -P \""+script+"\" -- \""+Path.Combine(input,"request.json")+"\"");
                Require(CreateProcessW(exe,cmd,IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,output,ref si,out proc),"Launch restricted Blender");
                if(!AssignProcessToJobObject(job,proc.process)){TerminateProcess(proc.process,71);Require(false,"Assign worker to job");}
                Require(ResumeThread(proc.thread)!=0xffffffff,"Start worker");
                var timer=Stopwatch.StartNew();
                while(WaitForSingleObject(proc.process,200)==258){
                    if(timer.Elapsed.TotalMinutes>6)throw new Exception("Conversion timed out.");
                    if(new FileInfo(log).Length>8388608)throw new Exception("Conversion log size limit.");
                }
                uint code;Require(GetExitCodeProcess(proc.process,out code),"Read worker exit");
                if(code!=0)Console.Error.WriteLine("Blender exit 0x"+code.ToString("X8"));
                return (int)code;
            }
        }finally{
            if(job!=IntPtr.Zero)CloseHandle(job);
            if(proc.thread!=IntPtr.Zero)CloseHandle(proc.thread);
            if(proc.process!=IntPtr.Zero)CloseHandle(proc.process);
            if(attr!=IntPtr.Zero){DeleteProcThreadAttributeList(attr);Marshal.FreeHGlobal(attr);}
            FreeSid(sid);
        }
    }
}
