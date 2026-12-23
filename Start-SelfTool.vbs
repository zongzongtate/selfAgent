Option Explicit

Dim fso, shell, rootDir, tauriExe, electronExe, mainJs, rendererHtml, batFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
tauriExe = fso.BuildPath(rootDir, "SelfTool.exe")
electronExe = fso.BuildPath(rootDir, "node_modules\electron\dist\electron.exe")
mainJs = fso.BuildPath(rootDir, "dist-electron\main\index.js")
rendererHtml = fso.BuildPath(rootDir, "dist-renderer\index.html")
batFile = fso.BuildPath(rootDir, "Start-SelfTool.bat")

shell.CurrentDirectory = rootDir

If fso.FileExists(tauriExe) Then
  ' Ultra-lightweight native Tauri v2 (Rust + WebView2) launch — zero console, <150ms startup
  shell.Run """" & tauriExe & """", 0, False
ElseIf fso.FileExists(electronExe) And fso.FileExists(mainJs) And fso.FileExists(rendererHtml) Then
  ' Fallback to Electron build if native SelfTool.exe is not present
  shell.Run """" & electronExe & """ """ & rootDir & """", 0, False
Else
  ' First-time install / build needs visible progress window
  shell.Run """" & batFile & """", 1, False
End If
