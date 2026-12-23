Option Explicit

Dim fso, shell, rootDir, electronExe, mainJs, rendererHtml, batFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = fso.BuildPath(rootDir, "node_modules\electron\dist\electron.exe")
mainJs = fso.BuildPath(rootDir, "dist-electron\main\index.js")
rendererHtml = fso.BuildPath(rootDir, "dist-renderer\index.html")
batFile = fso.BuildPath(rootDir, "Start-SelfTool.bat")

shell.CurrentDirectory = rootDir

If fso.FileExists(electronExe) And fso.FileExists(mainJs) And fso.FileExists(rendererHtml) Then
  ' Silent zero-console launch when already built
  shell.Run """" & electronExe & """ """ & rootDir & """", 0, False
Else
  ' First-time install / build needs visible progress window
  shell.Run """" & batFile & """", 1, False
End If
