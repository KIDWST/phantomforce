param([switch]$PrivateJson)

# Internal startup metadata, never an authorization or quiescence decision.
# The caller must isolate this helper under a hard subprocess deadline and must
# not log its private JSON. No environment block, arbitrary memory or WMI read.
# Microsoft's published structures are version-sensitive: unsupported/denied/
# malformed metadata fails closed. No numeric PEB offsets or info class 60.
# https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntqueryinformationprocess
# https://learn.microsoft.com/en-us/windows/win32/api/winternl/ns-winternl-peb
# https://learn.microsoft.com/en-us/windows/win32/api/winternl/ns-winternl-rtl_user_process_parameters
# https://learn.microsoft.com/en-us/windows/win32/api/tlhelp32/ns-tlhelp32-processentry32w

function Initialize-PFNativeGoogleProcessReader {
  if ('PFGoogleProcessReaderV1' -as [type]) { return }
  $source=@'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class PFGoogleProcessReaderV1 {
  const uint QueryInformation=0x0400, QueryLimitedInformation=0x1000, VmRead=0x0010, Synchronize=0x00100000;
  const int MaximumProcesses=8192, MaximumNodes=128, MaximumCommandBytes=65534;
  [StructLayout(LayoutKind.Sequential)] struct BasicInformation {
    public int ExitStatus; public IntPtr Peb; public UIntPtr Affinity; public int BasePriority; public UIntPtr Pid; public UIntPtr ParentPid;
  }
  [StructLayout(LayoutKind.Sequential)] struct PebPrefix {
    [MarshalAs(UnmanagedType.ByValArray,SizeConst=2)] public byte[] Reserved1;
    public byte BeingDebugged;
    [MarshalAs(UnmanagedType.ByValArray,SizeConst=1)] public byte[] Reserved2;
    [MarshalAs(UnmanagedType.ByValArray,SizeConst=2)] public IntPtr[] Reserved3;
    public IntPtr Ldr; public IntPtr ProcessParameters;
  }
  [StructLayout(LayoutKind.Sequential)] struct UnicodeString { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
  [StructLayout(LayoutKind.Sequential)] struct ParametersPrefix {
    [MarshalAs(UnmanagedType.ByValArray,SizeConst=16)] public byte[] Reserved1;
    [MarshalAs(UnmanagedType.ByValArray,SizeConst=10)] public IntPtr[] Reserved2;
    public UnicodeString ImagePathName; public UnicodeString CommandLine;
  }
  [StructLayout(LayoutKind.Sequential)] struct FileTime { public uint Low; public uint High; }
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] struct ProcessEntry {
    public uint Size, Usage, Pid; public UIntPtr DefaultHeap; public uint Module, Threads, ParentPid; public int Priority; public uint Flags;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)] public string Executable;
  }
  [UnmanagedFunctionPointer(CallingConvention.StdCall)] delegate int QueryProcessInformation(IntPtr process,int informationClass,out BasicInformation information,int size,out int used);
  [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags,uint processId);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool Process32FirstW(IntPtr snapshot,ref ProcessEntry entry);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool Process32NextW(IntPtr snapshot,ref ProcessEntry entry);
  [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint rights,bool inherit,int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetProcessId(IntPtr handle);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool IsWow64Process2(IntPtr handle,out ushort processMachine,out ushort nativeMachine);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr handle,out FileTime creation,out FileTime exit,out FileTime kernel,out FileTime user);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadProcessMemory(IntPtr handle,IntPtr address,[Out]byte[] buffer,UIntPtr size,out UIntPtr read);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool QueryFullProcessImageNameW(IntPtr handle,uint flags,StringBuilder image,ref uint size);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandleW(string name);
  [DllImport("kernel32.dll",CharSet=CharSet.Ansi)] static extern IntPtr GetProcAddress(IntPtr module,string name);

  public sealed class Metadata { public int ProcessId; public string CreatedTicks; public string Image; public string CommandLine; }
  public sealed class Inventory { public bool Complete; public Metadata[] Rows; }
  static Inventory Unavailable() { return new Inventory { Complete=false,Rows=new Metadata[0] }; }
  public static bool SupportedMachine(int pointerSize,ushort processMachine,ushort nativeMachine) {
    return pointerSize==8 && processMachine==0 && nativeMachine==0x8664;
  }
  public static bool ValidRange(long address,int size) {
    return address>0 && size>0 && size<=MaximumCommandBytes && address<=long.MaxValue-size;
  }
  public static bool ValidCommandDescriptor(int length,int maximum,long address) {
    return length>0 && length<=MaximumCommandBytes && (length&1)==0 && maximum>=length && maximum<=MaximumCommandBytes && (maximum&1)==0 && (address&1)==0 && ValidRange(address,length);
  }
  static byte[] Read(IntPtr process,IntPtr address,int size) {
    if(!ValidRange(address.ToInt64(),size)) throw new InvalidOperationException();
    byte[] result=new byte[size]; UIntPtr read;
    if(!ReadProcessMemory(process,address,result,(UIntPtr)(uint)size,out read)||read.ToUInt64()!=(ulong)size) { Array.Clear(result,0,result.Length); throw new InvalidOperationException(); }
    return result;
  }
  static T ReadStructure<T>(IntPtr process,IntPtr address) {
    if((address.ToInt64()&(IntPtr.Size-1))!=0)throw new InvalidOperationException();
    byte[] bytes=Read(process,address,Marshal.SizeOf(typeof(T))); GCHandle pin=GCHandle.Alloc(bytes,GCHandleType.Pinned);
    try { return (T)Marshal.PtrToStructure(pin.AddrOfPinnedObject(),typeof(T)); }
    finally { pin.Free(); Array.Clear(bytes,0,bytes.Length); }
  }
  static long CreationTicks(IntPtr process) {
    FileTime creation,exit,kernel,user;
    if(!GetProcessTimes(process,out creation,out exit,out kernel,out user))throw new InvalidOperationException();
    return DateTime.FromFileTimeUtc(((long)creation.High<<32)|creation.Low).Ticks;
  }
  static bool SameDescriptor(UnicodeString a,UnicodeString b) { return a.Length==b.Length&&a.MaximumLength==b.MaximumLength&&a.Buffer==b.Buffer; }
  public static int[] NodeProcessIds() {
    IntPtr snapshot=CreateToolhelp32Snapshot(0x00000002,0);
    if(snapshot==new IntPtr(-1)||snapshot==IntPtr.Zero) return null;
    try {
      Stopwatch budget=Stopwatch.StartNew(); ProcessEntry entry=new ProcessEntry(); entry.Size=(uint)Marshal.SizeOf(typeof(ProcessEntry));
      if(!Process32FirstW(snapshot,ref entry)) return Marshal.GetLastWin32Error()==18?new int[0]:null;
      List<int> result=new List<int>();HashSet<int> unique=new HashSet<int>();int count=0;
      do {
        if(++count>MaximumProcesses||budget.ElapsedMilliseconds>2000) return null;
        if(string.Equals(entry.Executable,"node.exe",StringComparison.OrdinalIgnoreCase)) {
          if(entry.Pid==0||entry.Pid>int.MaxValue||!unique.Add((int)entry.Pid)||result.Count>=MaximumNodes) return null;
          result.Add((int)entry.Pid);
        }
        entry.Size=(uint)Marshal.SizeOf(typeof(ProcessEntry));
      } while(Process32NextW(snapshot,ref entry));
      if(Marshal.GetLastWin32Error()!=18) return null;
      return result.ToArray();
    } catch { return null; } finally { CloseHandle(snapshot); }
  }
  public static Metadata ReadMetadata(int pid,long expectedCreationTicks) {
    if(pid<1||expectedCreationTicks<0) return null;
    ushort selfMachine,selfNative;
    if(!IsWow64Process2(GetCurrentProcess(),out selfMachine,out selfNative)||!SupportedMachine(IntPtr.Size,selfMachine,selfNative)) return null;
    IntPtr process=OpenProcess(QueryInformation|QueryLimitedInformation|VmRead|Synchronize,false,pid);
    if(process==IntPtr.Zero)return null;
    byte[] first=null,second=null;
    try {
      if(GetProcessId(process)!=(uint)pid||WaitForSingleObject(process,0)!=258)return null;
      ushort targetMachine,targetNative;
      if(!IsWow64Process2(process,out targetMachine,out targetNative)||!SupportedMachine(IntPtr.Size,targetMachine,targetNative))return null;
      long created=CreationTicks(process);
      if(expectedCreationTicks!=0&&created!=expectedCreationTicks)return null;
      uint capacity=32768;StringBuilder image=new StringBuilder((int)capacity);
      if(!QueryFullProcessImageNameW(process,0,image,ref capacity)||capacity==0||capacity>=32768||!string.Equals(Path.GetFileName(image.ToString()),"node.exe",StringComparison.OrdinalIgnoreCase))return null;
      IntPtr entry=GetProcAddress(GetModuleHandleW("ntdll.dll"),"NtQueryInformationProcess");if(entry==IntPtr.Zero)return null;
      QueryProcessInformation query=(QueryProcessInformation)Marshal.GetDelegateForFunctionPointer(entry,typeof(QueryProcessInformation));
      BasicInformation basic;int used;int size=Marshal.SizeOf(typeof(BasicInformation));
      if(query(process,0,out basic,size,out used)<0||used!=size||basic.Pid.ToUInt64()!=(ulong)pid)return null;
      PebPrefix peb=ReadStructure<PebPrefix>(process,basic.Peb);ParametersPrefix parameters=ReadStructure<ParametersPrefix>(process,peb.ProcessParameters);UnicodeString command=parameters.CommandLine;
      if(!ValidCommandDescriptor(command.Length,command.MaximumLength,command.Buffer.ToInt64()))return null;
      first=Read(process,command.Buffer,command.Length);second=Read(process,command.Buffer,command.Length);
      for(int index=0;index<first.Length;index++)if(first[index]!=second[index])return null;
      ParametersPrefix currentParameters=ReadStructure<ParametersPrefix>(process,peb.ProcessParameters);PebPrefix currentPeb=ReadStructure<PebPrefix>(process,basic.Peb);
      BasicInformation current;int currentUsed;
      if(query(process,0,out current,size,out currentUsed)<0||currentUsed!=size||current.Peb!=basic.Peb||current.Pid!=basic.Pid||!SameDescriptor(command,currentParameters.CommandLine)||currentPeb.ProcessParameters!=peb.ProcessParameters||CreationTicks(process)!=created||WaitForSingleObject(process,0)!=258)return null;
      string text=new UnicodeEncoding(false,false,true).GetString(first);
      if(text.IndexOf('\0')>=0||string.IsNullOrWhiteSpace(text))return null;
      return new Metadata{ProcessId=pid,CreatedTicks=created.ToString(System.Globalization.CultureInfo.InvariantCulture),Image=image.ToString(),CommandLine=text};
    } catch { return null; }
    finally { if(first!=null)Array.Clear(first,0,first.Length);if(second!=null)Array.Clear(second,0,second.Length);CloseHandle(process); }
  }
  public static Inventory Snapshot() {
    try {
      ushort selfMachine,selfNative;
      if(!IsWow64Process2(GetCurrentProcess(),out selfMachine,out selfNative)||!SupportedMachine(IntPtr.Size,selfMachine,selfNative))return Unavailable();
      Stopwatch budget=Stopwatch.StartNew();int[] ids=NodeProcessIds();if(ids==null)return Unavailable();
      List<Metadata> rows=new List<Metadata>();int characters=0;
      foreach(int pid in ids) {
        if(budget.ElapsedMilliseconds>2500)return Unavailable();
        Metadata row=ReadMetadata(pid,0);if(row==null)return Unavailable();
        characters+=row.CommandLine.Length+row.Image.Length+256;
        if(characters>500000)return Unavailable();rows.Add(row);
      }
      return new Inventory{Complete=true,Rows=rows.ToArray()};
    } catch { return Unavailable(); }
  }
}
'@
  Add-Type -TypeDefinition $source -ErrorAction Stop
}

function Get-PFNativeGoogleProcessMetadata {
  param([int]$ProcessId,[long]$ExpectedCreatedTicks=0)
  try { Initialize-PFNativeGoogleProcessReader; return [PFGoogleProcessReaderV1]::ReadMetadata($ProcessId,$ExpectedCreatedTicks) }
  catch { return $null }
}

function Get-PFNativeGoogleProcessInventory {
  try {
    Initialize-PFNativeGoogleProcessReader
    $result=[PFGoogleProcessReaderV1]::Snapshot()
    return [pscustomobject]@{complete=($result.Complete -eq $true);rows=@($result.Rows)}
  } catch { return [pscustomobject]@{complete=$false;rows=@()} }
}

if ($MyInvocation.InvocationName -ne '.') {
  [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
  $json='{"complete":false,"rows":[]}'
  if ($PrivateJson) {
    try {
      $result=Get-PFNativeGoogleProcessInventory
      $candidate=ConvertTo-Json -InputObject $result -Depth 4 -Compress
      if ($candidate.Length -le 1048576) { $json=$candidate }
    } catch { }
  }
  [Console]::Write($json)
}
