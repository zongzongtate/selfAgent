param(
  [string]$RootDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

$ErrorActionPreference = "Stop"
$desktop = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktop "SelfTool Workbench.lnk"
$vbsPath = Join-Path $RootDir "Start-SelfTool.vbs"

if (-not (Test-Path $vbsPath)) {
  throw "Launcher not found: $vbsPath"
}

$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($shortcutPath)
$sc.TargetPath = "wscript.exe"
$sc.Arguments = "`"$vbsPath`""
$sc.WorkingDirectory = $RootDir
$sc.Description = "SelfTool — Personal DIY Desktop Workbench"
$electronExe = Join-Path $RootDir "node_modules\electron\dist\electron.exe"
if (Test-Path $electronExe) {
  $sc.IconLocation = "$electronExe,0"
}
$sc.Save()

Write-Output "Created desktop shortcut: $shortcutPath"
