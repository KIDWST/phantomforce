param([Parameter(Mandatory = $true)][ValidateSet('Protect','Unprotect')][string]$Mode)

# Private subprocess protocol. Input/output are piped directly by Node; never
# use this with interactive plaintext, transcript output, or user-facing logs.
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Security
  $inputText = [Console]::In.ReadToEnd()
  if ($inputText.Length -gt 32768 -or $inputText -notmatch '^[A-Za-z0-9+/]+={0,2}$') { throw 'Invalid private payload.' }
  $bytes = [Convert]::FromBase64String($inputText)
  if ($bytes.Length -gt 16384) { throw 'Private payload exceeds its bound.' }
  $entropy = [Text.Encoding]::UTF8.GetBytes('phantomforce.native-google.master.v1')
  $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
  if ($Mode -eq 'Protect') { $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $entropy, $scope) }
  else { $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $entropy, $scope) }
  [Console]::Out.Write([Convert]::ToBase64String($result))
  [Array]::Clear($bytes, 0, $bytes.Length)
  [Array]::Clear($result, 0, $result.Length)
} catch {
  [Console]::Error.Write('Private Google key protection failed.')
  exit 1
}
