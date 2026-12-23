' Starts OSS-UI with no console window by running launch.bat hidden.
' Output goes to launch.log (overwritten each launch): a hidden window
' that fails leaves no other trace.
'
' One instance at a time: if this install's Electron is already running,
' a second click does nothing (the app's single-instance lock would just
' exit the extra copy anyway, leaving a hidden stack behind). The check
' looks at the executable path of electron.exe, not at command-line text,
' because any shell that merely mentions launch.bat used to count as one.
Set fso = CreateObject("Scripting.FileSystemObject")
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = dir
exe = LCase(dir & "\node_modules\electron\dist\electron.exe")

running = False
For Each proc in wmi.ExecQuery("Select ProcessId, ExecutablePath From Win32_Process Where Name = 'electron.exe'")
  If Not IsNull(proc.ExecutablePath) Then
    If LCase(proc.ExecutablePath) = exe Then running = True
  End If
Next
If running Then WScript.Quit 0

' A previous run that ended badly leaves its hidden console behind (the
' cmd.exe started for launch.bat below, plus the bun/concurrently/vite tree
' under it). That console holds launch.log open, so the redirect further down
' fails before launch.bat ever runs and the shortcut appears to do nothing;
' its vite also still holds port 5173. No Electron is running at this point,
' so any such console belongs to a dead run: stop its whole tree first.
For Each proc In wmi.ExecQuery("Select ProcessId, CommandLine From Win32_Process Where Name = 'cmd.exe'")
  If Not IsNull(proc.CommandLine) Then
    If InStr(LCase(proc.CommandLine), LCase(dir & "\launch.bat")) > 0 Then
      shell.Run "taskkill /PID " & proc.ProcessId & " /T /F", 0, True
    End If
  End If
Next

' The doubled quotes around the batch path are required: with the plain form
' (cmd /c "x.bat" > log) cmd swallows the redirect and exits silently.
shell.Run "cmd /c """ & """" & dir & "\launch.bat"" > """ & dir & "\launch.log"" 2>&1""", 0, False
