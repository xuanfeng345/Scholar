$ErrorActionPreference = 'Stop'
$ScholarRoot = Split-Path -Parent $PSScriptRoot
$ScholarSession = Get-Content -LiteralPath (Join-Path $ScholarRoot '.build\ui-review-session.json') -Raw | ConvertFrom-Json
$ScholarProcess = Get-Process -Id $ScholarSession.pid
if ($ScholarProcess.Path -ne (Join-Path $ScholarRoot '.build\frame-review\Scholar.exe')) { throw 'Refusing to inspect another window' }
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ScholarFrameCheck {
  public delegate bool EnumWindow(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindow callback, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref Point p);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr h, ref MonitorInfo info);
}
'@
$script:ScholarHandle = [IntPtr]::Zero
[ScholarFrameCheck]::EnumWindows({ param($h, $p)
  [uint32]$ScholarWindowPid = 0
  [ScholarFrameCheck]::GetWindowThreadProcessId($h, [ref]$ScholarWindowPid) | Out-Null
  if ($ScholarWindowPid -eq $ScholarSession.pid) {
    $ScholarRect = New-Object ScholarFrameCheck+Rect
    [ScholarFrameCheck]::GetWindowRect($h, [ref]$ScholarRect) | Out-Null
    if (($ScholarRect.Right - $ScholarRect.Left) -gt 500) { $script:ScholarHandle = $h; return $false }
  }
  return $true
}, [IntPtr]::Zero) | Out-Null
if ($script:ScholarHandle -eq [IntPtr]::Zero) { throw 'Test window not found' }
$ScholarRect = New-Object ScholarFrameCheck+Rect
[ScholarFrameCheck]::GetWindowRect($script:ScholarHandle, [ref]$ScholarRect) | Out-Null
$ScholarMonitor = New-Object ScholarFrameCheck+MonitorInfo
$ScholarMonitor.Size = [Runtime.InteropServices.Marshal]::SizeOf($ScholarMonitor)
[ScholarFrameCheck]::GetMonitorInfo([ScholarFrameCheck]::MonitorFromWindow($script:ScholarHandle, 2), [ref]$ScholarMonitor) | Out-Null
$ScholarStyle = [ScholarFrameCheck]::GetWindowLong($script:ScholarHandle, -16)
$ScholarWidthRatio = ($ScholarRect.Right - $ScholarRect.Left) / ($ScholarMonitor.Work.Right - $ScholarMonitor.Work.Left)
$ScholarHeightRatio = ($ScholarRect.Bottom - $ScholarRect.Top) / ($ScholarMonitor.Work.Bottom - $ScholarMonitor.Work.Top)
$ScholarClientOrigin = New-Object ScholarFrameCheck+Point
[ScholarFrameCheck]::ClientToScreen($script:ScholarHandle, [ref]$ScholarClientOrigin) | Out-Null
$ScholarResult = @{
  nativeTopInset = $ScholarClientOrigin.Y - $ScholarRect.Top
  styleCaptionBit = (($ScholarStyle -band 0xC00000) -eq 0xC00000)
  widthRatio = $ScholarWidthRatio; heightRatio = $ScholarHeightRatio
  window = $ScholarRect; workArea = $ScholarMonitor.Work
}
$ScholarResult | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\qa\frame-metrics.json')
$ScholarResult | ConvertTo-Json -Depth 4
# Tao preserves WS_CAPTION for native resize/snap while WM_NCCALCSIZE removes its visual area.
if ($ScholarResult.nativeTopInset -gt 12) { throw 'Unexpected native title-bar area above client content' }
if ([Math]::Abs($ScholarWidthRatio - .8) -gt .04 -or [Math]::Abs($ScholarHeightRatio - .9) -gt .04) { throw 'First-open proportions differ from specification on this monitor' }
