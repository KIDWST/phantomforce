param(
  [string]$ManifestJson = '',
  [object]$StartupLease = $null,
  [string]$PrivateRoot = '',
  [string]$LegacySourceRoot = '',
  [int]$InspectParentPid = 0,
  [switch]$Apply
)

# Trusted in-process startup maintenance only. The launcher owns the deployment
# mutex from BEFORE stopping/waiting for every API/bootstrap/worker writer until
# the replacement API binds. Mutex availability and dead PIDs do not establish a
# complete writer inventory; writersQuiesced is explicit trusted launcher evidence.
# Never use this as an online/age-based sweeper. Every deletion targets the same
# exclusively opened file object. The source entry is permitted ONLY after the
# planner authenticates the durable encrypted import and its exact source receipt.
# Pending entries likewise require authenticated scope/revision evidence. SHA/size
# are checked on the held handle; this helper does not infer import authority.
# Contracts: https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-createfilew
# https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle
# https://learn.microsoft.com/windows/win32/fileio/symbolic-link-effects-on-file-systems-functions
$ErrorActionPreference = 'Stop'

function New-PFLegacySocialRecoverySummary {
  param([string]$Reason, [object[]]$Rows = @())
  $ready = ($Reason -eq 'complete')
  [pscustomobject]@{ version = 1; mode = $(if ($Apply) { 'apply' } else { 'dry-run' }); ready = $ready;
    legacySocialPaused = (-not $ready); reason = $Reason; entries = @($Rows).Count; results = @($Rows) }
}

$nativeDefinition = @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;
namespace PhantomForce.LegacySocialPrivateRecoveryV1 {
  public sealed class Result { public string Status; public int Code; public Result(string status,int code) { Status=status; Code=code; } }
  public static class Native {
    const uint READ_ATTRIBUTES=0x80, READ_WRITE_DELETE=0xC0010080, SHARE_READ_WRITE=3, OPEN_EXISTING=3;
    const uint OPEN_REPARSE_BACKUP=0x02200000, DIRECTORY=0x10, REPARSE=0x400, TYPE_DISK=1;
    [StructLayout(LayoutKind.Sequential)] struct Info {
      public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write;
      public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow;
    }
    [StructLayout(LayoutKind.Sequential)] struct Disposition { public byte DeleteFile; }
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);
    [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetFileType(SafeFileHandle handle);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle,StringBuilder path,uint count,uint flags);
    [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool ReadFile(SafeFileHandle handle,byte[] buffer,uint count,out uint read,IntPtr overlapped);
    [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool SetFileInformationByHandle(SafeFileHandle handle,int kind,ref Disposition value,uint size);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern SafeFileHandle OpenProcess(uint access,bool inherit,int pid);
    [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool GetProcessTimes(SafeFileHandle process,out long creation,out long exit,out long kernel,out long user);
    public static long ProcessStartTicks(int pid) {
      if(pid<1) throw new InvalidOperationException();
      using(SafeFileHandle process=OpenProcess(0x1000,false,pid)) {
        long creation,exit,kernel,user;
        if(process.IsInvalid||!GetProcessTimes(process,out creation,out exit,out kernel,out user)) throw new InvalidOperationException();
        return DateTime.FromFileTimeUtc(creation).Ticks;
      }
    }
    static readonly Regex Marker=new Regex("\\A\\{\"pid\":([1-9][0-9]{0,9})\\}\\z",RegexOptions.CultureInvariant);
    static bool Same(string a,string b) { return String.Equals(a,b,StringComparison.OrdinalIgnoreCase); }
    static bool PlainPath(string path) {
      if(String.IsNullOrEmpty(path)||path.Length>4096||!Regex.IsMatch(path,"\\A[A-Za-z]:\\\\")) return false;
      if(path.IndexOfAny(new char[]{'<','>','|','"','?','*','/'})>=0||path.IndexOf(':',2)>=0) return false;
      foreach(char c in path) if(c<32||c==127) return false;
      string[] parts=path.Substring(3).Split('\\');
      foreach(string part in parts) if(part.Length==0||part=="."||part==".."||part.EndsWith(".")||part.EndsWith(" ")||Same(part,".git")) return false;
      try { return Same(Path.GetFullPath(path),path); } catch { return false; }
    }
    public static bool ValidRoots(string privateRoot,string sourceRoot,string codeRoot) {
      if(!PlainPath(privateRoot)||!PlainPath(sourceRoot)||Same(privateRoot,codeRoot)||privateRoot.StartsWith(codeRoot+"\\",StringComparison.OrdinalIgnoreCase)) return false;
      string[] forbidden={Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory)};
      foreach(string path in forbidden) if(Same(privateRoot,path)||Same(sourceRoot,path)) return false;
      return true;
    }
    public static bool ValidEntry(string root,string path,string kind,string codeRoot,string privateRoot,string sourceRoot) {
      if(!PlainPath(root)||!PlainPath(path)||!Same(Path.GetDirectoryName(path),root)) return false;
      if(kind=="legacy-social-source") { if(!Same(root,sourceRoot)) return false; } else { if(!Same(root,privateRoot)||Same(root,codeRoot)||root.StartsWith(codeRoot+"\\",StringComparison.OrdinalIgnoreCase)) return false; }
      string home=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
      if(Same(root,home)||Same(root,Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments))||Same(root,Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory))) return false;
      string pattern;
      switch(kind) {
        case "legacy-social-gate": pattern="social_df894ac4af9b769d09b328c500d127536d95bb304907cf1356d86ad5c482d5a1\\.lock"; break;
        case "legacy-social-master": pattern="social-master\\.bootstrap\\.lock"; break;
        case "legacy-social-migration": pattern="social-migration\\.lock"; break;
        case "legacy-social-pending": pattern="social-connections\\.v2\\.json\\.pending"; break;
        case "legacy-social-source": pattern="social-connections\\.json"; break;
        default: return false;
      }
      if(!Regex.IsMatch(Path.GetFileName(path),"\\A(?:"+pattern+")\\z",RegexOptions.CultureInvariant)) return false;
      try { DriveInfo drive=new DriveInfo(Path.GetPathRoot(root)); return drive.DriveType==DriveType.Fixed && Same(drive.DriveFormat,"NTFS"); } catch { return false; }
    }
    static Result Error(int code) { return new Result(code==2||code==3?"absent":code==32||code==33?"busy":"error",code); }
    static Result RecoveryError(int code,bool pending) { return pending&&(code==2||code==3)?new Result("pending_absent",code):Error(code); }
    static bool FinalPath(SafeFileHandle handle,string expected) {
      StringBuilder buffer=new StringBuilder(4097); uint length=GetFinalPathNameByHandleW(handle,buffer,4097,0);
      if(length==0||length>=4097) return false;
      string value=buffer.ToString(); if(!value.StartsWith("\\\\?\\",StringComparison.Ordinal)||value.StartsWith("\\\\?\\UNC\\",StringComparison.OrdinalIgnoreCase)) return false;
      return Same(value.Substring(4),expected);
    }
    public static Result RecoverEmpty(string root,string path,bool apply,Func<bool> lease) {
      return RecoverInternal(root,path,apply,lease,null,0,"empty");
    }
    public static Result RecoverPayload(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength) {
      if(sha256==null||!Regex.IsMatch(sha256,"\\A[a-f0-9]{64}\\z",RegexOptions.CultureInvariant)||byteLength<1||byteLength>8388608) return new Result("invalid_pending",0);
      return RecoverInternal(root,path,apply,lease,sha256,byteLength);
    }
    public static Result RecoverMarker(string root,string path,bool apply,Func<bool> lease,string purpose) {
      return RecoverInternal(root,path,apply,lease,null,0,purpose);
    }
    static Result RecoverInternal(string root,string path,bool apply,Func<bool> lease,string expectedHash,long expectedLength,string markerPurpose=null) {
      bool pending=expectedHash!=null;
      List<SafeFileHandle> pins=new List<SafeFileHandle>(); SafeFileHandle leaf=null;
      try {
        if(lease==null||!lease()) return new Result("lease_invalid",0);
        string drive=Path.GetPathRoot(root),current=drive;
        List<string> ancestors=new List<string>(); ancestors.Add(drive);
        foreach(string part in root.Substring(drive.Length).Split('\\')) { current=Path.Combine(current,part); ancestors.Add(current); }
        // Pin each actual directory without delete sharing. An attacker cannot
        // rename a validated ancestor or substitute a junction while it is held.
        foreach(string ancestor in ancestors) {
          SafeFileHandle pin=CreateFileW(ancestor,READ_ATTRIBUTES,SHARE_READ_WRITE,IntPtr.Zero,OPEN_EXISTING,OPEN_REPARSE_BACKUP,IntPtr.Zero);
          if(pin.IsInvalid) { int code=Marshal.GetLastWin32Error(); pin.Dispose(); return RecoveryError(code,pending); }
          pins.Add(pin); Info info;
          if(!GetFileInformationByHandle(pin,out info)) return Error(Marshal.GetLastWin32Error());
          if(GetFileType(pin)!=TYPE_DISK||(info.Attributes&DIRECTORY)==0) return new Result("denied_path",0);
          if((info.Attributes&REPARSE)!=0) return new Result("denied_reparse",0);
          if(!FinalPath(pin,ancestor)) return new Result("denied_path",0);
        }
        leaf=CreateFileW(path,READ_WRITE_DELETE,0,IntPtr.Zero,OPEN_EXISTING,OPEN_REPARSE_BACKUP,IntPtr.Zero);
        if(leaf.IsInvalid) { int code=Marshal.GetLastWin32Error(); return RecoveryError(code,pending); }
        Info held;
        if(!GetFileInformationByHandle(leaf,out held)) return Error(Marshal.GetLastWin32Error());
        if((held.Attributes&REPARSE)!=0) return new Result("denied_reparse",0);
        if(GetFileType(leaf)!=TYPE_DISK||(held.Attributes&DIRECTORY)!=0) return new Result("denied_path",0);
        if(held.Links!=1) return new Result("denied_link",0);
        if(!FinalPath(leaf,path)) return new Result("denied_path",0);
        if(pending) {
          if(held.SizeHigh!=0||held.SizeLow!=expectedLength) return new Result("invalid_pending",0);
          byte[] buffer=new byte[65536];
          try {
            using(SHA256 hash=SHA256.Create()) {
              uint remaining=held.SizeLow;
              while(remaining>0) {
                if(!lease()) return new Result("lease_invalid",0);
                uint count=Math.Min((uint)buffer.Length,remaining),read;
                if(!ReadFile(leaf,buffer,count,out read,IntPtr.Zero)) return Error(Marshal.GetLastWin32Error());
                if(read!=count) return new Result("invalid_pending",0);
                hash.TransformBlock(buffer,0,(int)read,buffer,0);remaining-=read;
              }
              hash.TransformFinalBlock(new byte[0],0,0);
              string actual=BitConverter.ToString(hash.Hash).Replace("-",String.Empty).ToLowerInvariant();
              int difference=0;for(int index=0;index<actual.Length;index++) difference|=actual[index]^expectedHash[index];
              if(difference!=0) return new Result("invalid_pending",0);
            }
          } finally { Array.Clear(buffer,0,buffer.Length); }
          Info after;
          if(!GetFileInformationByHandle(leaf,out after)) return Error(Marshal.GetLastWin32Error());
          if(after.SizeHigh!=held.SizeHigh||after.SizeLow!=held.SizeLow||after.Links!=1||after.IndexHigh!=held.IndexHigh||after.IndexLow!=held.IndexLow||after.Volume!=held.Volume) return new Result("invalid_pending",0);
        } else {
          if(held.SizeHigh!=0||held.SizeLow>(markerPurpose=="empty"?0:512)) return new Result("invalid_marker",0);
        if(held.SizeLow>0) {
          byte[] bytes=new byte[held.SizeLow]; uint read;
          if(!ReadFile(leaf,bytes,held.SizeLow,out read,IntPtr.Zero)) return Error(Marshal.GetLastWin32Error());
          if(read!=held.SizeLow) return new Result("invalid_marker",0);
          string marker; try { marker=new UTF8Encoding(false,true).GetString(bytes); } catch { return new Result("invalid_marker",0); }
          Regex protocol=markerPurpose==null?Marker:new Regex("\\A\\{\"version\":1,\"purpose\":\""+Regex.Escape(markerPurpose)+"\",\"pid\":([1-9][0-9]{0,9}),\"nonce\":\"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\"\\}\\z",RegexOptions.CultureInvariant);
          Match match=protocol.Match(marker); int pid;
          if(!match.Success||!Int32.TryParse(match.Groups[1].Value,NumberStyles.None,CultureInfo.InvariantCulture,out pid)||pid<1) return new Result("invalid_marker",0);
          // PID syntax is the protocol marker, never an ownership/staleness test.
        }
        }
        if(!lease()) return new Result("lease_invalid",0);
        if(!apply) return new Result("recoverable",0);
        Disposition disposition=new Disposition(); disposition.DeleteFile=1;
        if(!SetFileInformationByHandle(leaf,4,ref disposition,1)) return Error(Marshal.GetLastWin32Error());
        return new Result("recovered",0);
      } catch { return new Result("error",0); }
      finally { if(leaf!=null) leaf.Dispose(); for(int i=pins.Count-1;i>=0;i--) pins[i].Dispose(); }
    }
  }
  // Live private IPC, not an authority reconstructed from argv, JSON or a flag.
  // The trusted launcher creates this only while holding its deployment mutex
  // after a complete writer inventory. Host-admin code replacement is outside
  // this boundary. The broker does not itself infer writer quiescence.
  public sealed class StartupBroker : IDisposable {
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes { public int Length; public IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] public bool Inherit; }
    [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string descriptor,uint revision,out IntPtr result,out uint size);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
    static extern SafePipeHandle CreateNamedPipeW(string name,uint mode,uint pipeMode,uint instances,uint output,uint input,uint timeout,ref SecurityAttributes security);
    [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
    static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
    readonly string operation,repoRoot,parentTicks,nonce,digest,pipeName;
    readonly int parentPid; readonly long issuedAt,expiresAt; readonly byte[] key;
    readonly NamedPipeServerStream pipe; readonly CancellationTokenSource cancellation;
    readonly ManualResetEventSlim bound=new ManualResetEventSlim(false);
    readonly object clockLock=new object();
    readonly Stopwatch elapsed=Stopwatch.StartNew(); readonly Task task;
    Process child; long childTicks,highWater; volatile bool disposed,authenticated;
    public bool Authenticated { get { return authenticated&&!disposed; } }
    public static long UtcMilliseconds() { return (long)(DateTime.UtcNow-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds; }
    static string Json(string value) {
      StringBuilder output=new StringBuilder("\"");
      for(int i=0;i<value.Length;i++) { char c=value[i];
        switch(c) { case '"':output.Append("\\\"");break;case '\\':output.Append("\\\\");break;case '\b':output.Append("\\b");break;case '\f':output.Append("\\f");break;case '\n':output.Append("\\n");break;case '\r':output.Append("\\r");break;case '\t':output.Append("\\t");break;
        default: if(c<32||(Char.IsSurrogate(c)&&!(Char.IsHighSurrogate(c)&&i+1<value.Length&&Char.IsLowSurrogate(value[i+1]))&&!(Char.IsLowSurrogate(c)&&i>0&&Char.IsHighSurrogate(value[i-1])))) output.Append("\\u"+((int)c).ToString("x4",CultureInfo.InvariantCulture));else output.Append(c);break; }
      }
      return output.Append('"').ToString();
    }
    string Message(string domain,int nodePid,string challenge) {
      return "["+Json(domain)+","+Json(operation)+","+Json(repoRoot)+","+parentPid.ToString(CultureInfo.InvariantCulture)+","+Json(parentTicks)+","+Json(nonce)+","+Json(digest)+","+nodePid.ToString(CultureInfo.InvariantCulture)+","+Json(challenge)+","+issuedAt.ToString(CultureInfo.InvariantCulture)+","+expiresAt.ToString(CultureInfo.InvariantCulture)+"]";
    }
    string Mac(string message) { using(HMACSHA256 hmac=new HMACSHA256(key)) return BitConverter.ToString(hmac.ComputeHash(Encoding.UTF8.GetBytes(message))).Replace("-",String.Empty).ToLowerInvariant(); }
    bool Current() {
      lock(clockLock) {
        long now=UtcMilliseconds();if(disposed||now<highWater||now>=expiresAt||elapsed.ElapsedMilliseconds>=expiresAt-issuedAt) return false;
        highWater=now;return Native.ProcessStartTicks(parentPid).ToString(CultureInfo.InvariantCulture)==parentTicks;
      }
    }
    public StartupBroker(string operation,string repoRoot,int parentPid,string parentTicks,string nonce,string digest,long issuedAt,long expiresAt,string pipeName,string handshakeKey,string sid) {
      long now=UtcMilliseconds();
      if(!Regex.IsMatch(operation,"\\A(?:bootstrap|prepare|finalize|gmail-resume|gmail-migrate|accounts-resume|accounts-migrate)\\z")||!Regex.IsMatch(nonce,"\\A[A-Za-z0-9_-]{43}\\z")||!Regex.IsMatch(digest,"\\A[a-f0-9]{64}\\z")||!Regex.IsMatch(pipeName,"\\Apf-social-startup-[A-Za-z0-9_-]{43}\\z")||!Regex.IsMatch(handshakeKey,"\\A[A-Za-z0-9_-]{43}\\z")||!Regex.IsMatch(sid,"\\AS-[0-9]+(?:-[0-9]+)+\\z")||String.IsNullOrEmpty(repoRoot)||repoRoot.Length>4096||!String.Equals(Path.GetFullPath(repoRoot),repoRoot,StringComparison.OrdinalIgnoreCase)||parentPid!=Process.GetCurrentProcess().Id||Native.ProcessStartTicks(parentPid).ToString(CultureInfo.InvariantCulture)!=parentTicks||issuedAt>now||expiresAt<=now||expiresAt<=issuedAt||expiresAt-issuedAt>30000) throw new InvalidOperationException();
      this.operation=operation;this.repoRoot=repoRoot;this.parentPid=parentPid;this.parentTicks=parentTicks;this.nonce=nonce;this.digest=digest;this.issuedAt=issuedAt;this.expiresAt=expiresAt;this.pipeName=pipeName;highWater=now;
      key=Encoding.UTF8.GetBytes(handshakeKey);
      IntPtr descriptor=IntPtr.Zero;SafePipeHandle handle=null;
      try {
        uint size;if(!ConvertStringSecurityDescriptorToSecurityDescriptorW("D:P(A;;GA;;;"+sid+")",1,out descriptor,out size)) throw new InvalidOperationException();
        SecurityAttributes security=new SecurityAttributes();security.Length=Marshal.SizeOf(typeof(SecurityAttributes));security.Descriptor=descriptor;security.Inherit=false;
        handle=CreateNamedPipeW("\\\\.\\pipe\\"+pipeName,0x40000003,0,1,4096,4096,0,ref security);
        if(handle.IsInvalid) throw new InvalidOperationException();
        pipe=new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);handle=null;
      } finally { if(handle!=null)handle.Dispose();if(descriptor!=IntPtr.Zero)LocalFree(descriptor); }
      cancellation=new CancellationTokenSource();cancellation.CancelAfter((int)(expiresAt-now));task=Task.Run((Func<Task>)Run);
    }
    public void BindChild(Process value) { if(child!=null||value==null||value.HasExited||!Current())throw new InvalidOperationException();child=value;childTicks=Native.ProcessStartTicks(value.Id);bound.Set(); }
    async Task Run() {
      try {
        await pipe.WaitForConnectionAsync(cancellation.Token).ConfigureAwait(false);
        if(!bound.Wait(2000,cancellation.Token)||!Current()||child==null||child.HasExited) return;
        uint actualPid;if(!GetNamedPipeClientProcessId(pipe.SafePipeHandle,out actualPid)||actualPid!=(uint)child.Id||Native.ProcessStartTicks(child.Id)!=childTicks) return;
        byte[] buffer=new byte[1024];int length=0;
        while(length<buffer.Length) { int count=await pipe.ReadAsync(buffer,length,1,cancellation.Token).ConfigureAwait(false);if(count!=1||!Current())return;if(buffer[length++]=='\n')break; }
        string text=new UTF8Encoding(false,true).GetString(buffer,0,length);Array.Clear(buffer,0,buffer.Length);
        Match match=Regex.Match(text,"\\A\\{\"version\":1,\"nodePid\":([1-9][0-9]{0,9}),\"startupNonce\":\"([A-Za-z0-9_-]{43})\",\"challenge\":\"([A-Za-z0-9_-]{43})\",\"mac\":\"([a-f0-9]{64})\"\\}\\n\\z",RegexOptions.CultureInvariant);
        int nodePid;if(!match.Success||!Int32.TryParse(match.Groups[1].Value,out nodePid)||nodePid!=child.Id||match.Groups[2].Value!=nonce||!Current())return;
        string expected=Mac(Message("phantomforce.legacy-social.startup.challenge.v1",nodePid,match.Groups[3].Value)),actual=match.Groups[4].Value;int difference=0;for(int i=0;i<expected.Length;i++)difference|=expected[i]^actual[i];if(difference!=0)return;
        string accept=Mac(Message("phantomforce.legacy-social.startup.accept.v1",nodePid,match.Groups[3].Value));
        byte[] response=Encoding.UTF8.GetBytes("{\"version\":1,\"mac\":\""+accept+"\"}\n");if(!Current()||child.HasExited||Native.ProcessStartTicks(child.Id)!=childTicks)return;
        await pipe.WriteAsync(response,0,response.Length,cancellation.Token).ConfigureAwait(false);await pipe.FlushAsync(cancellation.Token).ConfigureAwait(false);authenticated=true;
        // Keep the actual private parent channel open until the operation ends.
        // A second connection has no issuing broker and cannot replay this lease.
        await Task.Delay((int)Math.Max(1,expiresAt-UtcMilliseconds()),cancellation.Token).ConfigureAwait(false);
      } catch { } finally { try{pipe.Dispose();}catch{} }
    }
    public void Dispose() { if(disposed)return;disposed=true;try{cancellation.Cancel();}catch{}try{pipe.Dispose();}catch{}try{bound.Set();}catch{}try{task.Wait(1000);}catch{}cancellation.Dispose();bound.Dispose();Array.Clear(key,0,key.Length); }
  }
}
'@

if ($InspectParentPid -ne 0) {
  # Fixed, bounded, read-only child verifier. No command line, image, credentials,
  # configuration or private file data is returned; this branch cannot recover.
  try {
    if ($env:OS -ne 'Windows_NT' -or $InspectParentPid -lt 1 -or $Apply -or $ManifestJson -or $StartupLease -or $PrivateRoot -or $LegacySourceRoot) { throw 'Invalid inspection.' }
    if (-not ('PhantomForce.LegacySocialPrivateRecoveryV1.Native' -as [type])) { Add-Type -TypeDefinition $nativeDefinition -ErrorAction Stop }
    $ticks=[PhantomForce.LegacySocialPrivateRecoveryV1.Native]::ProcessStartTicks($InspectParentPid)
    return (ConvertTo-Json -InputObject ([ordered]@{version=1;pid=$InspectParentPid;startTimeUtcTicks=$ticks.ToString([Globalization.CultureInfo]::InvariantCulture)}) -Compress)
  } catch { return '{"version":1,"available":false}' }
}

try {
  if ($env:OS -ne 'Windows_NT') { return (New-PFLegacySocialRecoverySummary 'windows_required') }
  # Snapshot every field before any file or callback work. This is an internal
  # object, never a browser/JSON authority assertion or a cryptographic capability.
  if (-not $StartupLease) { return (New-PFLegacySocialRecoverySummary 'lease_invalid') }
  $lease = [pscustomobject]@{ version = $StartupLease.version; phase = $StartupLease.phase; ownerPid = $StartupLease.ownerPid;
    ownerStartTimeUtcTicks = $StartupLease.ownerStartTimeUtcTicks; ownerThreadId = $StartupLease.ownerThreadId;
    createdAtUtcTicks = $StartupLease.createdAtUtcTicks; expiresAtUtcTicks = $StartupLease.expiresAtUtcTicks;
    writersQuiesced = $StartupLease.writersQuiesced; stoppedWriterPids = @($StartupLease.stoppedWriterPids); mutex = $StartupLease.mutex }
  $process = [Diagnostics.Process]::GetCurrentProcess()
  try { $ownerStart = $process.StartTime.ToUniversalTime().Ticks } finally { $process.Dispose() }
  if ($lease.version -cne 1 -or $lease.phase -cne 'startup-maintenance' -or $lease.writersQuiesced -isnot [bool] -or -not $lease.writersQuiesced -or
    $lease.ownerPid -cne $PID -or $lease.ownerStartTimeUtcTicks -cne $ownerStart -or $lease.ownerThreadId -cne [Threading.Thread]::CurrentThread.ManagedThreadId -or
    $lease.mutex -isnot [Threading.Mutex] -or $lease.createdAtUtcTicks -isnot [long] -or $lease.expiresAtUtcTicks -isnot [long] -or
    $lease.expiresAtUtcTicks -le $lease.createdAtUtcTicks -or ($lease.expiresAtUtcTicks - $lease.createdAtUtcTicks) -gt [TimeSpan]::FromMinutes(2).Ticks -or
    @($lease.stoppedWriterPids).Count -gt 64) { return (New-PFLegacySocialRecoverySummary 'lease_invalid') }
  $seenPids = @{}
  foreach ($writerPid in $lease.stoppedWriterPids) {
    if ($writerPid -isnot [int] -or $writerPid -lt 1 -or $writerPid -eq $PID -or $seenPids.ContainsKey($writerPid)) { return (New-PFLegacySocialRecoverySummary 'lease_invalid') }
    $seenPids[$writerPid] = $true
  }
  $leaseClock=[pscustomobject]@{highWater=[DateTime]::UtcNow.Ticks;budget=[Diagnostics.Stopwatch]::StartNew()}
  $leaseRemainingMs=($lease.expiresAtUtcTicks-$leaseClock.highWater)/[TimeSpan]::TicksPerMillisecond
  $validateLease = [Func[bool]]{
    try {
      $at = [DateTime]::UtcNow.Ticks
      if ($at -lt $lease.createdAtUtcTicks -or $at -lt $leaseClock.highWater -or $at -ge $lease.expiresAtUtcTicks -or $leaseClock.budget.Elapsed.TotalMilliseconds -ge $leaseRemainingMs -or $lease.ownerPid -ne $PID -or
        $lease.ownerThreadId -ne [Threading.Thread]::CurrentThread.ManagedThreadId) { return $false }
      $leaseClock.highWater=$at
      foreach ($writerPid in $lease.stoppedWriterPids) {
        try { $writer = [Diagnostics.Process]::GetProcessById($writerPid); try { if (-not $writer.HasExited) { return $false } } finally { $writer.Dispose() } }
        catch [ArgumentException] { }
      }
      # This only probes same-thread reentrant/available access. The launcher's
      # ownership and complete writer inventory remain required trusted evidence.
      $acquired = $false
      try { $acquired = $lease.mutex.WaitOne(0); return $acquired }
      catch [Threading.AbandonedMutexException] { $acquired = $true; return $false }
      finally { if ($acquired) { $lease.mutex.ReleaseMutex() } }
    } catch { return $false }
  }
  if (-not $validateLease.Invoke()) { return (New-PFLegacySocialRecoverySummary 'lease_invalid') }
  if ([string]::IsNullOrWhiteSpace($ManifestJson) -or [Text.Encoding]::UTF8.GetByteCount($ManifestJson) -gt 16384) { return (New-PFLegacySocialRecoverySummary 'manifest_invalid') }
  # Exact shallow JSON grammar: legacy lock entries have three string properties;
  # authenticated pending entries have five, including one bounded integer.
  # Validate each entry's unique literal keys before PS5 JSON decoding.
  $ws = '[ \t\r\n]*'
  $jsonString = '"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"'
  $property = '(?:"(?<key>root|lockPath|kind|sha256)"' + $ws + ':' + $ws + $jsonString + '|"(?<key>byteLength)"' + $ws + ':' + $ws + '[1-9][0-9]{0,7})'
  $entry = '\{' + $ws + $property + '(?:' + $ws + ',' + $ws + $property + '){2}(?:(?:' + $ws + ',' + $ws + $property + '){2})?' + $ws + '\}'
  $grammar = [regex]::new('\A' + $ws + '\[' + $ws + '(?:(?<entry>' + $entry + ')' + $ws + '(?:,' + $ws + '(?<entry>' + $entry + ')' + $ws + ')*)?\]' + $ws + '\z', [Text.RegularExpressions.RegexOptions]::CultureInvariant, [TimeSpan]::FromMilliseconds(250))
  $entryGrammar=[regex]::new('\A'+$entry+'\z',[Text.RegularExpressions.RegexOptions]::CultureInvariant,[TimeSpan]::FromMilliseconds(250))
  $matched = $grammar.Match($ManifestJson)
  if (-not $matched.Success -or $matched.Groups['entry'].Captures.Count -gt 5) { return (New-PFLegacySocialRecoverySummary 'manifest_invalid') }
  $entries = @(); $index = 0; $seenPaths = @{}
  foreach ($capture in $matched.Groups['entry'].Captures) {
    $entryMatch=$entryGrammar.Match($capture.Value)
    $keys=@($entryMatch.Groups['key'].Captures|ForEach-Object {$_.Value})
    if (-not $entryMatch.Success -or @($keys|Sort-Object -Unique).Count -ne $keys.Count) { return (New-PFLegacySocialRecoverySummary 'manifest_invalid') }
    $value = ConvertFrom-Json -InputObject $capture.Value -ErrorAction Stop
    $hash=$null;$length=0L
    if ($value.kind -ceq 'legacy-social-pending' -or $value.kind -ceq 'legacy-social-source') {
      $maximumPendingBytes=8388608
      if($keys.Count -ne 5 -or $value.sha256 -isnot [string] -or $value.sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or ($value.byteLength -isnot [int] -and $value.byteLength -isnot [long]) -or $value.byteLength -lt 1 -or $value.byteLength -gt $maximumPendingBytes){return (New-PFLegacySocialRecoverySummary 'manifest_invalid')}
      $hash=$value.sha256;$length=[long]$value.byteLength
    }elseif($keys.Count -ne 3 -or @($keys|Where-Object {$_ -notin @('root','lockPath','kind')}).Count -gt 0){return (New-PFLegacySocialRecoverySummary 'manifest_invalid')}
    $entries += [pscustomobject]@{ root = [string]$value.root; lockPath = [string]$value.lockPath; kind = [string]$value.kind; sha256=$hash; byteLength=$length }
    $index++
  }
  if (-not ('PhantomForce.LegacySocialPrivateRecoveryV1.Native' -as [type])) { Add-Type -TypeDefinition $nativeDefinition -ErrorAction Stop }
  $codeRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
  if (-not [PhantomForce.LegacySocialPrivateRecoveryV1.Native]::ValidRoots($PrivateRoot,$LegacySourceRoot,$codeRoot)) { return (New-PFLegacySocialRecoverySummary 'manifest_invalid') }
  foreach ($entryValue in $entries) {
    if (-not [PhantomForce.LegacySocialPrivateRecoveryV1.Native]::ValidEntry($entryValue.root, $entryValue.lockPath, $entryValue.kind, $codeRoot, $PrivateRoot, $LegacySourceRoot) -or
      $seenPaths.ContainsKey($entryValue.lockPath)) { return (New-PFLegacySocialRecoverySummary 'manifest_invalid') }
    $seenPaths[$entryValue.lockPath] = $true
  }
  $rows = @(); $index = 0; $ready = $true
  foreach ($entryValue in $entries) {
    if($entryValue.kind -ceq 'legacy-social-pending' -or $entryValue.kind -ceq 'legacy-social-source'){$outcome=[PhantomForce.LegacySocialPrivateRecoveryV1.Native]::RecoverPayload($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,$entryValue.sha256,$entryValue.byteLength)}
    elseif($entryValue.kind -ceq 'legacy-social-master'){$outcome=[PhantomForce.LegacySocialPrivateRecoveryV1.Native]::RecoverMarker($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,'legacy-social-key-bootstrap')}
    elseif($entryValue.kind -ceq 'legacy-social-migration'){$outcome=[PhantomForce.LegacySocialPrivateRecoveryV1.Native]::RecoverMarker($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,'legacy-social-migration')}
    else{$outcome=[PhantomForce.LegacySocialPrivateRecoveryV1.Native]::RecoverEmpty($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease)}
    $rows += [pscustomobject]@{ index = $index; kind = $entryValue.kind; status = $outcome.Status; code = $outcome.Code }
    if ($outcome.Status -notin @('absent','recovered')) { $ready = $false }
    $index++
  }
  if (-not $validateLease.Invoke()) { return (New-PFLegacySocialRecoverySummary 'lease_invalid' $rows) }
  return (New-PFLegacySocialRecoverySummary $(if ($ready) { 'complete' } elseif (-not $Apply -and @($rows | Where-Object { $_.status -eq 'recoverable' }).Count -gt 0) { 'dry_run_pending_recovery' } else { 'recovery_incomplete' }) $rows)
} catch {
  # The parent must continue the rest of PhantomForce with legacy social paused.
  # Never emit exception text, paths, marker contents, PIDs, or provider secrets.
  return (New-PFLegacySocialRecoverySummary 'recovery_unavailable')
}
