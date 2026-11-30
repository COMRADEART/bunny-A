# APEX UIX-04 / PRF-01 live probe. Starts a disposable Host (scratch data dir, free port; never the installed Host)
# and the built BunnyA.exe with scratch config, measures desktop cold start / idle CPU / memory, then shows a borderless
# fullscreen window on the notch's monitor (brought to the foreground the way user input would) and checks that the
# notch hides and comes back. Prints one JSON line. Build first: native/windows/build.ps1.

param([ValidateSet('Debug','Release')][string]$Configuration = 'Debug')
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$scratch = Join-Path $env:TEMP ("apex-live-" + [guid]::NewGuid().ToString('N').Substring(0,8))
$data = Join-Path $scratch 'host'; $cfg = Join-Path $scratch 'cfg'
New-Item -ItemType Directory -Force $data, $cfg | Out-Null
$l = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, 0); $l.Start(); $port = $l.LocalEndpoint.Port; $l.Stop()
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices; using System.Collections.Generic;
public static class W {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int s);
  public static IntPtr Find(uint pid, string title) { IntPtr found = IntPtr.Zero;
    EnumWindows((h, p) => { uint q; GetWindowThreadProcessId(h, out q); if (q == pid) { var sb = new StringBuilder(256); GetWindowText(h, sb, 256); if (sb.ToString() == title) { found = h; return false; } } return true; }, IntPtr.Zero); return found; }
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static void Foreground(IntPtr h) { keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); SetForegroundWindow(h); }
  public static int Quns() { int s; return SHQueryUserNotificationState(out s) == 0 ? s : -1; }
}
"@
$out = [ordered]@{}
$env:BUNNY_HOST_DATA_DIRECTORY = $data; $env:BUNNY_HOST_PORT = "$port"
$host_ = Start-Process node -ArgumentList '--experimental-strip-types','scripts/bunny-host.mjs' -WorkingDirectory $repo -PassThru -WindowStyle Hidden
$app = $null
try {
  $deadline = (Get-Date).AddSeconds(90)
  while ($true) { try { if ((Invoke-WebRequest "http://127.0.0.1:$port/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { break } } catch {}; if ((Get-Date) -gt $deadline) { throw 'host did not start' }; Start-Sleep -Milliseconds 100 }
  $env:BUNNY_HOST_CREDENTIALS_FILE = Join-Path $data 'credentials.json'; $env:BUNNY_CONFIG_DIRECTORY = $cfg
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $app = Start-Process "$repo\native\windows\BunnyA\bin\$Configuration\net8.0-windows\BunnyA.exe" -PassThru
  $main = [IntPtr]::Zero; $notch = [IntPtr]::Zero
  while ($sw.Elapsed.TotalSeconds -lt 30 -and ($main -eq [IntPtr]::Zero -or $notch -eq [IntPtr]::Zero -or -not [W]::IsWindowVisible($notch))) {
    if ($main -eq [IntPtr]::Zero) { $main = [W]::Find([uint32]$app.Id, 'Bunny A — Native Workstation'); if ($main -ne [IntPtr]::Zero) { $out.mainWindowMs = $sw.ElapsedMilliseconds } }
    if ($notch -eq [IntPtr]::Zero) { $notch = [W]::Find([uint32]$app.Id, 'Bunny Island Notch') }
    if ($notch -ne [IntPtr]::Zero -and [W]::IsWindowVisible($notch) -and -not $out.notchVisibleMs) { $out.notchVisibleMs = $sw.ElapsedMilliseconds }
    Start-Sleep -Milliseconds 20
  }
  $out.notchFound = $notch -ne [IntPtr]::Zero
  Start-Sleep -Seconds 15
  $p = Get-Process -Id $app.Id; $c0 = $p.TotalProcessorTime.TotalSeconds; $t0 = Get-Date
  Start-Sleep -Seconds 30
  $p = Get-Process -Id $app.Id; $wall = ((Get-Date) - $t0).TotalSeconds
  $out.desktopIdleCpuPctOfMachine = [math]::Round(($p.TotalProcessorTime.TotalSeconds - $c0) / ($wall * [Environment]::ProcessorCount) * 100, 3)
  $out.desktopWorkingSetMB = [math]::Round($p.WorkingSet64 / 1MB); $out.desktopPrivateMB = [math]::Round($p.PrivateMemorySize64 / 1MB)
  $hp = Get-Process -Id $host_.Id; $out.hostWorkingSetMB = [math]::Round($hp.WorkingSet64 / 1MB)
  # Fullscreen yield: a borderless maximized topmost window on the notch's monitor.
  $out.notchVisibleBefore = [W]::IsWindowVisible($notch)
  $screen = [Windows.Forms.Screen]::FromHandle($notch)
  $f = New-Object Windows.Forms.Form
  $f.FormBorderStyle = 'None'; $f.StartPosition = 'Manual'; $f.Location = $screen.Bounds.Location; $f.TopMost = $true; $f.BackColor = 'Black'; $f.Text = 'APEX fullscreen probe'
  $f.Show(); [W]::Foreground($f.Handle); $f.WindowState = 'Maximized'
  $end = (Get-Date).AddSeconds(2.5); while ((Get-Date) -lt $end) { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 }
  $out.qunsDuringFullscreen = [W]::Quns()
  $out.probeWasForeground = ([W]::GetForegroundWindow() -eq $f.Handle)
  $out.notchVisibleDuringFullscreen = [W]::IsWindowVisible($notch)
  $f.Close(); $f.Dispose()
  $end = (Get-Date).AddSeconds(2.5); while ((Get-Date) -lt $end) { [Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 20 }
  $out.notchVisibleAfter = [W]::IsWindowVisible($notch)
} catch { $out.error = "$_" }
finally {
  if ($app) { Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue }
  taskkill /PID $host_.Id /T /F | Out-Null
  Start-Sleep -Milliseconds 500
  Remove-Item -Recurse -Force $scratch -ErrorAction SilentlyContinue
}
$out | ConvertTo-Json -Compress
