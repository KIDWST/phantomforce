param(
  [string]$ManifestJson = '',
  [object]$StartupLease = $null,
  [switch]$Apply
)

# Trusted in-process startup maintenance only. The launcher owns the deployment
# mutex from BEFORE stopping/waiting for every API/bootstrap/worker writer until
# the replacement API binds. Mutex availability and dead PIDs do not establish a
# complete writer inventory; writersQuiesced is explicit trusted launcher evidence.
# Never use this as an online/age-based sweeper: current Node close();unlink(path)
# releases have an ABA gap. This helper never unlinks by pathname or changes committed data.
# Authenticated pending entries require the private startup planner to
# authenticate the known indexed family's encrypted envelope/scope/revision before
# supplying its exact SHA256/length. This helper does not infer family authority.
# Contracts: https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-createfilew
# https://learn.microsoft.com/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle
# https://learn.microsoft.com/windows/win32/fileio/symbolic-link-effects-on-file-systems-functions
$ErrorActionPreference = 'Stop'

function New-PFRecoverySummary {
  param([string]$Reason, [object[]]$Rows = @())
  $ready = ($Reason -eq 'complete')
  [pscustomobject]@{ version = 1; mode = $(if ($Apply) { 'apply' } else { 'dry-run' }); ready = $ready;
    nativeGmailPaused = (-not $ready); reason = $Reason; entries = @($Rows).Count; results = @($Rows) }
}

$nativeDefinition = @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;
namespace PhantomForce.GooglePrivateLockRecoveryV1 {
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
    public static bool ValidEntry(string root,string path,string kind,string codeRoot) {
      if(!PlainPath(root)||!PlainPath(path)||!Same(Path.GetDirectoryName(path),root)) return false;
      if(Same(root,codeRoot)||root.StartsWith(codeRoot+"\\",StringComparison.OrdinalIgnoreCase)) return false;
      string home=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
      if(Same(root,home)||Same(root,Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments))||Same(root,Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory))) return false;
      string pattern;
      switch(kind) {
        case "project": pattern="gproject_[a-f0-9]{64}\\.lock"; break;
        case "vault": pattern="ggc_[a-f0-9]{64}\\.json\\.lock"; break;
        case "vault-pending": pattern="ggc_[a-f0-9]{64}\\.json\\.pending"; break;
        case "lifecycle-pending": pattern="gproject_[a-f0-9]{64}\\.json\\.pending"; break;
        case "slot-pending": pattern="gslot_[a-f0-9]{64}\\.json\\.pending"; break;
        case "youtube-slot-pending": pattern="yslot_[a-f0-9]{64}\\.json\\.pending"; break;
        case "cache": pattern="[a-f0-9]{64}\\.json\\.lock"; break;
        case "youtube-cache": pattern="youtube_[a-f0-9]{64}\\.json\\.lock"; break;
        case "youtube-pending": pattern="youtube_[a-f0-9]{64}\\.json\\.pending"; break;
        case "acl": pattern="gpolicy_[a-f0-9]{64}\\.json\\.lock"; break;
        case "oauth-state": pattern="pending\\.lock"; break;
        case "oauth-master": pattern="oauth-master\\.bootstrap\\.lock"; break;
        case "operator-config": pattern="oauth-clients\\.encrypted\\.json\\.lock"; break;
        case "attempt": pattern="gslot_[a-f0-9]{64}\\.json\\.lock"; break;
        case "youtube-attempt": pattern="yslot_[a-f0-9]{64}\\.json\\.lock"; break;
        case "meta-app": pattern="meta_app_[a-f0-9]{64}\\.lock"; break;
        case "meta-master": pattern="meta-master\\.bootstrap\\.lock"; break;
        case "meta-configuration": pattern="meta-configuration\\.lock"; break;
        case "meta-pending": pattern="meta_app_[a-f0-9]{64}\\.json\\.pending"; break;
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
    public static Result Recover(string root,string path,bool apply,Func<bool> lease) {
      return RecoverInternal(root,path,apply,lease,null,0);
    }
    public static Result RecoverPending(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength) {
      return RecoverAuthenticatedPending(root,path,apply,lease,sha256,byteLength,12582912);
    }
    public static Result RecoverVaultPending(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength) {
      return RecoverAuthenticatedPending(root,path,apply,lease,sha256,byteLength,2097152);
    }
    public static Result RecoverLifecyclePending(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength) {
      return RecoverAuthenticatedPending(root,path,apply,lease,sha256,byteLength,4194304);
    }
    public static Result RecoverSlotPending(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength) {
      return RecoverAuthenticatedPending(root,path,apply,lease,sha256,byteLength,196608);
    }
    public static Result RecoverYouTubeSlotPending(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength) {
      return RecoverAuthenticatedPending(root,path,apply,lease,sha256,byteLength,786432);
    }
    public static Result RecoverMetaPending(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength) {
      return RecoverAuthenticatedPending(root,path,apply,lease,sha256,byteLength,33554432);
    }
    public static Result RecoverMetaMaster(string root,string path,bool apply,Func<bool> lease) {
      return RecoverInternal(root,path,apply,lease,null,0,"native-meta-key-bootstrap");
    }
    public static Result RecoverMetaConfiguration(string root,string path,bool apply,Func<bool> lease) {
      return RecoverInternal(root,path,apply,lease,null,0,"native-meta-configuration");
    }
    static Result RecoverAuthenticatedPending(string root,string path,bool apply,Func<bool> lease,string sha256,long byteLength,long maximumBytes) {
      if(sha256==null||!Regex.IsMatch(sha256,"\\A[a-f0-9]{64}\\z",RegexOptions.CultureInvariant)||byteLength<1||byteLength>maximumBytes) return new Result("invalid_pending",0);
      return RecoverInternal(root,path,apply,lease,sha256,byteLength);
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
          if(held.SizeHigh!=0||held.SizeLow>(markerPurpose==null?64:512)) return new Result("invalid_marker",0);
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
}
'@

try {
  if ($env:OS -ne 'Windows_NT') { return (New-PFRecoverySummary 'windows_required') }
  # Snapshot every field before any file or callback work. This is an internal
  # object, never a browser/JSON authority assertion or a cryptographic capability.
  if (-not $StartupLease) { return (New-PFRecoverySummary 'lease_invalid') }
  $lease = [pscustomobject]@{ version = $StartupLease.version; phase = $StartupLease.phase; ownerPid = $StartupLease.ownerPid;
    ownerStartTimeUtcTicks = $StartupLease.ownerStartTimeUtcTicks; ownerThreadId = $StartupLease.ownerThreadId;
    createdAtUtcTicks = $StartupLease.createdAtUtcTicks; expiresAtUtcTicks = $StartupLease.expiresAtUtcTicks;
    writersQuiesced = $StartupLease.writersQuiesced; stoppedWriterPids = @($StartupLease.stoppedWriterPids); mutex = $StartupLease.mutex }
  $process = [Diagnostics.Process]::GetCurrentProcess()
  try { $ownerStart = $process.StartTime.ToUniversalTime().Ticks } finally { $process.Dispose() }
  if ($lease.version -cne 1 -or $lease.phase -cne 'startup-maintenance' -or $lease.writersQuiesced -isnot [bool] -or -not $lease.writersQuiesced -or
    $lease.ownerPid -cne $PID -or $lease.ownerStartTimeUtcTicks -cne $ownerStart -or $lease.ownerThreadId -cne [Threading.Thread]::CurrentThread.ManagedThreadId -or
    $lease.mutex -isnot [Threading.Mutex] -or $lease.createdAtUtcTicks -isnot [long] -or $lease.expiresAtUtcTicks -isnot [long] -or
    $lease.expiresAtUtcTicks -le $lease.createdAtUtcTicks -or ($lease.expiresAtUtcTicks - $lease.createdAtUtcTicks) -gt [TimeSpan]::FromMinutes(5).Ticks -or
    @($lease.stoppedWriterPids).Count -gt 64) { return (New-PFRecoverySummary 'lease_invalid') }
  $seenPids = @{}
  foreach ($writerPid in $lease.stoppedWriterPids) {
    if ($writerPid -isnot [int] -or $writerPid -lt 1 -or $writerPid -eq $PID -or $seenPids.ContainsKey($writerPid)) { return (New-PFRecoverySummary 'lease_invalid') }
    $seenPids[$writerPid] = $true
  }
  $validateLease = [Func[bool]]{
    try {
      $at = [DateTime]::UtcNow.Ticks
      if ($at -lt $lease.createdAtUtcTicks -or $at -ge $lease.expiresAtUtcTicks -or $lease.ownerPid -ne $PID -or
        $lease.ownerThreadId -ne [Threading.Thread]::CurrentThread.ManagedThreadId) { return $false }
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
  if (-not $validateLease.Invoke()) { return (New-PFRecoverySummary 'lease_invalid') }
  if ([string]::IsNullOrWhiteSpace($ManifestJson) -or [Text.Encoding]::UTF8.GetByteCount($ManifestJson) -gt 131072) { return (New-PFRecoverySummary 'manifest_invalid') }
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
  if (-not $matched.Success -or $matched.Groups['entry'].Captures.Count -gt 512) { return (New-PFRecoverySummary 'manifest_invalid') }
  $entries = @(); $index = 0; $seenPaths = @{}
  foreach ($capture in $matched.Groups['entry'].Captures) {
    $entryMatch=$entryGrammar.Match($capture.Value)
    $keys=@($entryMatch.Groups['key'].Captures|ForEach-Object {$_.Value})
    if (-not $entryMatch.Success -or @($keys|Sort-Object -Unique).Count -ne $keys.Count) { return (New-PFRecoverySummary 'manifest_invalid') }
    $value = ConvertFrom-Json -InputObject $capture.Value -ErrorAction Stop
    $hash=$null;$length=0L
    if ($value.kind -ceq 'youtube-pending' -or $value.kind -ceq 'vault-pending' -or $value.kind -ceq 'lifecycle-pending' -or $value.kind -ceq 'slot-pending' -or $value.kind -ceq 'youtube-slot-pending' -or $value.kind -ceq 'meta-pending') {
      $maximumPendingBytes=if($value.kind -ceq 'slot-pending'){196608}elseif($value.kind -ceq 'youtube-slot-pending'){786432}elseif($value.kind -ceq 'vault-pending'){2097152}elseif($value.kind -ceq 'lifecycle-pending'){4194304}elseif($value.kind -ceq 'meta-pending'){33554432}else{12582912}
      if($keys.Count -ne 5 -or $value.sha256 -isnot [string] -or $value.sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or ($value.byteLength -isnot [int] -and $value.byteLength -isnot [long]) -or $value.byteLength -lt 1 -or $value.byteLength -gt $maximumPendingBytes){return (New-PFRecoverySummary 'manifest_invalid')}
      $hash=$value.sha256;$length=[long]$value.byteLength
    }elseif($keys.Count -ne 3 -or @($keys|Where-Object {$_ -notin @('root','lockPath','kind')}).Count -gt 0){return (New-PFRecoverySummary 'manifest_invalid')}
    $entries += [pscustomobject]@{ root = [string]$value.root; lockPath = [string]$value.lockPath; kind = [string]$value.kind; sha256=$hash; byteLength=$length }
    $index++
  }
  if (-not ('PhantomForce.GooglePrivateLockRecoveryV1.Native' -as [type])) { Add-Type -TypeDefinition $nativeDefinition -ErrorAction Stop }
  $codeRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
  foreach ($entryValue in $entries) {
    if (-not [PhantomForce.GooglePrivateLockRecoveryV1.Native]::ValidEntry($entryValue.root, $entryValue.lockPath, $entryValue.kind, $codeRoot) -or
      $seenPaths.ContainsKey($entryValue.lockPath)) { return (New-PFRecoverySummary 'manifest_invalid') }
    $seenPaths[$entryValue.lockPath] = $true
  }
  $rows = @(); $index = 0; $ready = $true
  foreach ($entryValue in $entries) {
    if($entryValue.kind -ceq 'youtube-pending'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverPending($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,$entryValue.sha256,$entryValue.byteLength)}
    elseif($entryValue.kind -ceq 'vault-pending'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverVaultPending($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,$entryValue.sha256,$entryValue.byteLength)}
    elseif($entryValue.kind -ceq 'lifecycle-pending'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverLifecyclePending($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,$entryValue.sha256,$entryValue.byteLength)}
    elseif($entryValue.kind -ceq 'slot-pending'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverSlotPending($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,$entryValue.sha256,$entryValue.byteLength)}
    elseif($entryValue.kind -ceq 'youtube-slot-pending'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverYouTubeSlotPending($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,$entryValue.sha256,$entryValue.byteLength)}
    elseif($entryValue.kind -ceq 'meta-pending'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverMetaPending($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease,$entryValue.sha256,$entryValue.byteLength)}
    elseif($entryValue.kind -ceq 'meta-master'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverMetaMaster($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease)}
    elseif($entryValue.kind -ceq 'meta-configuration'){$outcome=[PhantomForce.GooglePrivateLockRecoveryV1.Native]::RecoverMetaConfiguration($entryValue.root,$entryValue.lockPath,$Apply.IsPresent,$validateLease)}
    else{$outcome = [PhantomForce.GooglePrivateLockRecoveryV1.Native]::Recover($entryValue.root, $entryValue.lockPath, $Apply.IsPresent, $validateLease)}
    $rows += [pscustomobject]@{ index = $index; kind = $entryValue.kind; status = $outcome.Status; code = $outcome.Code }
    if ($outcome.Status -notin @('absent','recovered')) { $ready = $false }
    $index++
  }
  if (-not $validateLease.Invoke()) { return (New-PFRecoverySummary 'lease_invalid' $rows) }
  return (New-PFRecoverySummary $(if ($ready) { 'complete' } elseif (-not $Apply -and @($rows | Where-Object { $_.status -eq 'recoverable' }).Count -gt 0) { 'dry_run_pending_recovery' } else { 'recovery_incomplete' }) $rows)
} catch {
  # The parent must continue the rest of PhantomForce with native Gmail paused.
  # Never emit exception text, paths, marker contents, PIDs, or provider secrets.
  return (New-PFRecoverySummary 'recovery_unavailable')
}
