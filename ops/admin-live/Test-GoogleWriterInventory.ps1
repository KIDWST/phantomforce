$ErrorActionPreference='Stop'
$helper=Join-Path $PSScriptRoot 'Get-GoogleWriterInventory.ps1'
$launcher=Join-Path $PSScriptRoot 'Start-Hermes.ps1'
. $helper
$errors=$null;$tokens=$null;$tree=[Management.Automation.Language.Parser]::ParseFile($launcher,[ref]$tokens,[ref]$errors)
if($errors){throw 'Launcher syntax invalid.'}
foreach($definition in $tree.FindAll({param($entry)$entry -is [Management.Automation.Language.FunctionDefinitionAst] -and $entry.Name -in @('ConvertTo-PFStartupArgument','Get-PFStartupCommandArguments','Invoke-PFStartupBoundedCapture')},$true)){. ([scriptblock]::Create($definition.Extent.Text))}
$script:checks=0
function Assert-Inventory {param([bool]$Value,[string]$Message)if(-not $Value){throw $Message};$script:checks++}
Initialize-PFNativeGoogleProcessReader
Assert-Inventory ([PFGoogleProcessReaderV1]::SupportedMachine(8,0,0x8664)) 'Native AMD64 is supported.'
foreach($machine in @(@(4,0,0x8664),@(8,0x014c,0x8664),@(8,0,0xaa64),@(8,0x8664,0xaa64))){Assert-Inventory (-not [PFGoogleProcessReaderV1]::SupportedMachine($machine[0],$machine[1],$machine[2])) 'Cross-architecture inspection must fail closed.'}
Assert-Inventory ([PFGoogleProcessReaderV1]::ValidCommandDescriptor(10,12,65536)) 'A bounded aligned UTF16 descriptor is valid.'
foreach($descriptor in @(@(0,2,65536),@(3,4,65536),@(4,3,65536),@(4,5,65536),@(4,4,0),@(4,4,65537),@(65536,65536,65536),@(4,4,-1),@(10,10,([long]::MaxValue-3)))){Assert-Inventory (-not [PFGoogleProcessReaderV1]::ValidCommandDescriptor($descriptor[0],$descriptor[1],$descriptor[2])) 'Invalid, unaligned, oversized or overflowing command descriptors must fail closed.'}
Assert-Inventory ($null -eq (Get-PFNativeGoogleProcessMetadata 0)) 'A nonpositive PID must be rejected.'
Assert-Inventory ($null -eq (Get-PFNativeGoogleProcessMetadata -1)) 'A negative PID must be rejected.'
Assert-Inventory ($null -eq (Get-PFNativeGoogleProcessMetadata $PID)) 'Non-Node command lines must not be read.'
$child=$null
$fixtureTemporary=Join-Path ([IO.Path]::GetTempPath()) ('pf-google-inventory-fixture-'+[Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($fixtureTemporary)
try {
  # Compile the production Snapshot body in an isolated type with only its
  # enumeration dependency replaced by an empty array. Actual 32-bit PowerShell
  # supplies the unsupported machine; no production test hook is exposed.
  $helperErrors=$null;$helperTokens=$null;$helperTree=[Management.Automation.Language.Parser]::ParseFile($helper,[ref]$helperTokens,[ref]$helperErrors)
  if($helperErrors){throw 'Native helper syntax invalid.'}
  $nativeSourceAst=@($helperTree.FindAll({param($entry)$entry -is [Management.Automation.Language.StringConstantExpressionAst] -and $entry.StringConstantType -eq 'SingleQuotedHereString'},$true))
  if($nativeSourceAst.Count -ne 1){throw 'Native source fixture could not locate its exact source.'}
  $nativeSource=$nativeSourceAst[0].Value
  $emptySource=$nativeSource.Replace('int[] ids=NodeProcessIds();','int[] ids=new int[0];')
  if($emptySource -ceq $nativeSource){throw 'Empty enumeration fixture was not applied.'}
  $emptySource=$emptySource.Replace('PFGoogleProcessReaderV1','PFGoogleEmptyInventoryFixtureV1')
  $x86Shell=Join-Path $env:WINDIR 'SysWOW64\WindowsPowerShell\v1.0\powershell.exe'
  Assert-Inventory ([IO.File]::Exists($x86Shell)) 'The target Windows host needs its actual x86 inspector for the empty-list unsupported-machine regression.'
  $emptyFixture=Join-Path $fixtureTemporary 'unsupported-empty.ps1'
  $emptyBody='$ErrorActionPreference=''Stop'''+[Environment]::NewLine+'try { Add-Type -TypeDefinition @'''+[Environment]::NewLine+$emptySource+[Environment]::NewLine+'''@ -ErrorAction Stop'+[Environment]::NewLine+
    '$result=[PFGoogleEmptyInventoryFixtureV1]::Snapshot();[Console]::Write((ConvertTo-Json -InputObject @{compiled=$true;inspectorUnsupported=([IntPtr]::Size -eq 4);complete=$result.Complete;rowCount=$result.Rows.Length} -Compress)) } catch { [Console]::Write(''{"compiled":false}'') }'
  [IO.File]::WriteAllText($emptyFixture,$emptyBody,[Text.UTF8Encoding]::new($false))
  $emptyProbe=[Diagnostics.ProcessStartInfo]::new();$emptyProbe.FileName=$x86Shell
  $emptyProbe.Arguments='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '+(ConvertTo-PFStartupArgument $emptyFixture)
  $emptyText=Invoke-PFStartupBoundedCapture $emptyProbe 5000 4096
  $emptyResult=$null;if($null -ne $emptyText){$emptyResult=ConvertFrom-Json $emptyText}
  Assert-Inventory ($null -ne $emptyResult -and $emptyResult.compiled -eq $true -and $emptyResult.inspectorUnsupported -eq $true -and $emptyResult.complete -eq $false -and $emptyResult.rowCount -eq 0) 'An actual unsupported inspector must reject even an empty native inventory before reporting completeness.'
  $node=(Get-Command node -ErrorAction Stop).Source
  $info=[Diagnostics.ProcessStartInfo]::new();$info.FileName=$node;$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.RedirectStandardOutput=$true
  $code='process.stdout.write("ready\n");setInterval(()=>{},1000);'
  $expected=@($node,'-e',$code,'fixture with spaces','literal"quote','unicode-Ω')
  $info.Arguments=@($expected|Select-Object -Skip 1|ForEach-Object {ConvertTo-PFStartupArgument $_}) -join ' '
  $child=[Diagnostics.Process]::Start($info);$ready=$child.StandardOutput.ReadLineAsync()
  if(-not $ready.Wait(3000) -or $ready.Result -cne 'ready'){throw 'Synthetic Node failed to start.'}
  $null=$child.Handle;$created=$child.StartTime.ToUniversalTime().Ticks
  $row=Get-PFNativeGoogleProcessMetadata $child.Id $created
  Assert-Inventory ($null -ne $row) 'Synthetic metadata should be readable.'
  Assert-Inventory ($row.Image -eq $node -and $row.ProcessId -eq $child.Id -and $row.CreatedTicks -ceq [string]$created) 'Image, PID and creation time must match one pinned process.'
  $actual=@(Get-PFStartupCommandArguments $row.CommandLine)
  Assert-Inventory (($actual|ConvertTo-Json -Compress) -ceq ($expected|ConvertTo-Json -Compress)) 'Native arguments must round-trip quotes, spaces and Unicode without shell expansion.'
  Assert-Inventory ($null -eq (Get-PFNativeGoogleProcessMetadata $child.Id ($created+1))) 'An expected-creation mismatch must reject a reused or changed identity.'
  $ids=[PFGoogleProcessReaderV1]::NodeProcessIds()
  Assert-Inventory ($null -ne $ids -and @($ids).Count -le 128 -and $ids -contains $child.Id) 'Bounded Toolhelp enumeration should include the owned synthetic Node.'
  $shell=Join-Path $PSHOME 'powershell.exe';if(-not [IO.File]::Exists($shell)){$shell=Join-Path $PSHOME 'pwsh.exe'}
  $probe=[Diagnostics.ProcessStartInfo]::new();$probe.FileName=$shell
  $probe.Arguments='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '+(ConvertTo-PFStartupArgument $helper)
  Assert-Inventory ((Invoke-PFStartupBoundedCapture $probe 5000 1048576) -ceq '{"complete":false,"rows":[]}') 'Ordinary CLI invocation must not disclose command lines.'
  $probe.Arguments+=' -PrivateJson'
  $clock=[Diagnostics.Stopwatch]::StartNew();$text=Invoke-PFStartupBoundedCapture $probe 5000 1048576
  Assert-Inventory ($null -ne $text -and $text.Length -le 1048576 -and $clock.ElapsedMilliseconds -lt 6500) 'Private metadata transport must finish within the independent subprocess deadline.'
  $inventory=ConvertFrom-Json $text
  Assert-Inventory ($inventory.complete -is [bool] -and $inventory.rows -is [array] -and @($inventory.PSObject.Properties.Name).Count -eq 2) 'Private IPC returns only a fixed bounded envelope.'
  if($inventory.complete){
    $owned=@($inventory.rows|Where-Object {$_.ProcessId -eq $child.Id})
    Assert-Inventory ($owned.Count -eq 1 -and $owned[0].CreatedTicks -ceq [string]$created -and $owned[0].CommandLine -ceq $row.CommandLine) 'Complete private inventory must preserve the exact synthetic binding.'
  }else{Assert-Inventory ($inventory.rows.Count -eq 0) 'An incomplete inventory must not expose partial rows as safe authority.'}
  $ownedPid=$child.Id;$child.Kill();$null=$child.WaitForExit(3000)
  Assert-Inventory ($null -eq (Get-PFNativeGoogleProcessMetadata $ownedPid $created)) 'An exited synthetic owner must be rejected.'
  Write-Output ('Google writer inventory: '+$script:checks+' checks passed; synthetic process only, private metadata not printed, no service restart.')
}finally{
  if($child){try{if(-not $child.HasExited){$child.Kill();$null=$child.WaitForExit(3000)}}finally{$child.Dispose()}}
  $full=[IO.Path]::GetFullPath($fixtureTemporary);$parent=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
  if(-not $full.StartsWith($parent+'\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($full) -notmatch '^pf-google-inventory-fixture-[a-f0-9]{32}$'){throw 'Unsafe inventory fixture cleanup.'}
  if([IO.Directory]::Exists($full)){[IO.Directory]::Delete($full,$true)}
}
