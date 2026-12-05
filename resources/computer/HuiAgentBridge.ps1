param(
  [int]$Port = 47831,
  [string]$TokenFile = "",
  [string]$LogFile = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$script:frameCheckAt = [DateTime]::MinValue
$script:frameCheckRecords = @()
$script:frameCheckActive = ""
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

if (-not ("HuiAgent.Native" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace HuiAgent {
  public static class Native {
    [DllImport("user32.dll")]
    private static extern bool SetCursorPos(int x, int y);

    [DllImport("user32.dll")]
    private static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extraInfo);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr handle, System.Text.StringBuilder text, int count);

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr handle, out RECT rect);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr handle, int command);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr handle);

    [DllImport("user32.dll")]
    private static extern void keybd_event(byte virtualKey, byte scanCode, uint flags, UIntPtr extraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT {
      public int Left;
      public int Top;
      public int Right;
      public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT {
      public uint type;
      public InputUnion data;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion {
      [FieldOffset(0)] public KEYBDINPUT keyboard;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT {
      public ushort virtualKey;
      public ushort scanCode;
      public uint flags;
      public uint time;
      public UIntPtr extraInfo;
    }

    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
    private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
    private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
    private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
    private const uint MOUSEEVENTF_WHEEL = 0x0800;
    private const uint MOUSEEVENTF_HWHEEL = 0x1000;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;
    private const int SW_RESTORE = 9;

    public static void InitializeDpi() {
      try { SetProcessDPIAware(); } catch { }
    }

    public static Rectangle VirtualScreen() {
      return SystemInformation.VirtualScreen;
    }

    public static IntPtr ForegroundHandle() {
      return GetForegroundWindow();
    }

    public static string TitleOf(IntPtr handle) {
      var text = new System.Text.StringBuilder(1024);
      GetWindowText(handle, text, text.Capacity);
      return text.ToString();
    }

    public static string ForegroundTitle() {
      return TitleOf(GetForegroundWindow());
    }

    public static Rectangle WindowRect(IntPtr handle) {
      RECT rect;
      if (handle == IntPtr.Zero || !GetWindowRect(handle, out rect)) {
        return Rectangle.Empty;
      }
      return Rectangle.FromLTRB(rect.Left, rect.Top, rect.Right, rect.Bottom);
    }

    public static bool Visible(IntPtr handle) {
      return handle != IntPtr.Zero && IsWindowVisible(handle);
    }

    public static bool FocusWindow(IntPtr handle) {
      if (handle == IntPtr.Zero) return false;
      if (IsIconic(handle)) ShowWindow(handle, SW_RESTORE);
      ShowWindow(handle, SW_RESTORE);
      return SetForegroundWindow(handle);
    }

    public static string CaptureJpeg(
      Rectangle requested,
      int quality,
      int maxEdge,
      out int width,
      out int height
    ) {
      var bounds = Rectangle.Intersect(requested, VirtualScreen());
      if (bounds.Width <= 0 || bounds.Height <= 0) {
        throw new InvalidOperationException("The selected window is outside the visible desktop");
      }
      using (var source = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb))
      using (var sourceGraphics = Graphics.FromImage(source)) {
        sourceGraphics.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
        var scale = Math.Min(1.0, (double)maxEdge / Math.Max(bounds.Width, bounds.Height));
        width = Math.Max(1, (int)Math.Round(bounds.Width * scale));
        height = Math.Max(1, (int)Math.Round(bounds.Height * scale));
        using (var target = new Bitmap(width, height, PixelFormat.Format24bppRgb))
        using (var graphics = Graphics.FromImage(target))
        using (var stream = new MemoryStream()) {
          graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          graphics.DrawImage(source, 0, 0, width, height);
          var codec = Array.Find(ImageCodecInfo.GetImageEncoders(), item => item.MimeType == "image/jpeg");
          using (var parameters = new EncoderParameters(1)) {
            parameters.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
            target.Save(stream, codec, parameters);
          }
          return Convert.ToBase64String(stream.ToArray());
        }
      }
    }

    private static Point PointIn(Rectangle bounds, double nx, double ny) {
      return new Point(
        bounds.Left + (int)Math.Round(Math.Max(0, Math.Min(1, nx)) * Math.Max(0, bounds.Width - 1)),
        bounds.Top + (int)Math.Round(Math.Max(0, Math.Min(1, ny)) * Math.Max(0, bounds.Height - 1))
      );
    }

    public static void MoveInRect(Rectangle bounds, double nx, double ny) {
      var point = PointIn(bounds, nx, ny);
      SetCursorPos(point.X, point.Y);
    }

    private static void ClickPoint(Point point, string button, int count) {
      SetCursorPos(point.X, point.Y);
      uint down = MOUSEEVENTF_LEFTDOWN;
      uint up = MOUSEEVENTF_LEFTUP;
      if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
      if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
      for (var i = 0; i < Math.Max(1, Math.Min(3, count)); i++) {
        mouse_event(down, 0, 0, 0, UIntPtr.Zero);
        mouse_event(up, 0, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(45);
      }
    }

    public static void ClickInRect(Rectangle bounds, double nx, double ny, string button, int count) {
      ClickPoint(PointIn(bounds, nx, ny), button, count);
    }

    public static void ClickAt(int x, int y, string button, int count) {
      ClickPoint(new Point(x, y), button, count);
    }

    public static void ScrollInRect(Rectangle bounds, double nx, double ny, int amount, bool horizontal) {
      MoveInRect(bounds, nx, ny);
      mouse_event(horizontal ? MOUSEEVENTF_HWHEEL : MOUSEEVENTF_WHEEL, 0, 0, amount * 120, UIntPtr.Zero);
    }

    public static void DragInRect(
      Rectangle bounds,
      double fromX,
      double fromY,
      double toX,
      double toY,
      string button
    ) {
      var from = PointIn(bounds, fromX, fromY);
      var to = PointIn(bounds, toX, toY);
      SetCursorPos(from.X, from.Y);
      uint down = MOUSEEVENTF_LEFTDOWN;
      uint up = MOUSEEVENTF_LEFTUP;
      if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
      if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
      mouse_event(down, 0, 0, 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(100);
      SetCursorPos(to.X, to.Y);
      System.Threading.Thread.Sleep(120);
      mouse_event(up, 0, 0, 0, UIntPtr.Zero);
    }

    public static void Key(byte virtualKey, bool keyUp) {
      keybd_event(virtualKey, 0, keyUp ? KEYEVENTF_KEYUP : 0, UIntPtr.Zero);
      System.Threading.Thread.Sleep(18);
    }

    public static void TypeText(string text) {
      foreach (var character in text) {
        var inputs = new INPUT[2];
        inputs[0].type = 1;
        inputs[0].data.keyboard.scanCode = character;
        inputs[0].data.keyboard.flags = KEYEVENTF_UNICODE;
        inputs[1].type = 1;
        inputs[1].data.keyboard.scanCode = character;
        inputs[1].data.keyboard.flags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
        System.Threading.Thread.Sleep(2);
      }
    }
  }
}
"@ -ReferencedAssemblies System.Windows.Forms, System.Drawing
}

[HuiAgent.Native]::InitializeDpi() | Out-Null

$script:maxElements = 700
$script:snapshots = @{}
$script:snapshotOrder = New-Object System.Collections.ArrayList
$script:processNames = @{}

function Get-BridgeToken {
  if ($env:HUIAGENT_BRIDGE_TOKEN) { return [string]$env:HUIAGENT_BRIDGE_TOKEN }
  if ($TokenFile -and (Test-Path -LiteralPath $TokenFile)) {
    return (Get-Content -LiteralPath $TokenFile -Raw).Trim()
  }
  throw "HuiAgent bridge token is missing"
}

$script:token = Get-BridgeToken
if ($script:token.Length -lt 24) { throw "HuiAgent bridge token is too short" }

function Write-Log([string]$message) {
  if (-not $LogFile) { return }
  try {
    $line = "{0} {1}`r`n" -f (Get-Date).ToString("s"), $message
    [System.IO.File]::AppendAllText($LogFile, $line, [System.Text.Encoding]::UTF8)
  } catch {
  }
}

function Test-AllowedRemote([string]$address) {
  if ($address -eq "127.0.0.1" -or $address -eq "::1") { return $true }
  return $address -eq "192.168.240.1"
}

function Get-HttpRequest($stream) {
  $buffer = New-Object System.IO.MemoryStream
  $chunk = New-Object byte[] 8192
  $headerEnd = -1
  $contentLength = 0
  while ($true) {
    $read = $stream.Read($chunk, 0, $chunk.Length)
    if ($read -le 0) { throw "Connection closed before request was complete" }
    $buffer.Write($chunk, 0, $read)
    $bytes = $buffer.ToArray()
    if ($headerEnd -lt 0) {
      for ($index = 0; $index -le $bytes.Length - 4; $index++) {
        if ($bytes[$index] -eq 13 -and $bytes[$index + 1] -eq 10 -and
            $bytes[$index + 2] -eq 13 -and $bytes[$index + 3] -eq 10) {
          $headerEnd = $index
          break
        }
      }
      if ($headerEnd -ge 0) {
        $headerText = [System.Text.Encoding]::ASCII.GetString($bytes, 0, $headerEnd)
        foreach ($line in ($headerText -split "`r`n")) {
          if ($line -match "^(?i)Content-Length:\s*(\d+)\s*$") {
            $contentLength = [int]$Matches[1]
          }
        }
      }
    }
    if ($headerEnd -ge 0 -and $bytes.Length -ge ($headerEnd + 4 + $contentLength)) { break }
    if ($bytes.Length -gt 16MB) { throw "Request is too large" }
  }

  $all = $buffer.ToArray()
  $headerText = [System.Text.Encoding]::ASCII.GetString($all, 0, $headerEnd)
  $lines = $headerText -split "`r`n"
  $requestLine = $lines[0] -split " "
  $target = $requestLine[1]
  $targetParts = $target.Split("?", 2)
  $query = @{}
  if ($targetParts.Count -gt 1 -and $targetParts[1]) {
    foreach ($pair in $targetParts[1].Split("&")) {
      $kv = $pair.Split("=", 2)
      if ($kv[0]) {
        $key = [Uri]::UnescapeDataString($kv[0]).ToLowerInvariant()
        $value = if ($kv.Count -gt 1) { [Uri]::UnescapeDataString($kv[1]) } else { "" }
        $query[$key] = $value
      }
    }
  }
  $headers = @{}
  foreach ($line in ($lines | Select-Object -Skip 1)) {
    $index = $line.IndexOf(":")
    if ($index -gt 0) {
      $headers[$line.Substring(0, $index).Trim().ToLowerInvariant()] =
        $line.Substring($index + 1).Trim()
    }
  }
  $bodyStart = $headerEnd + 4
  $body = if ($contentLength -gt 0) {
    [System.Text.Encoding]::UTF8.GetString($all, $bodyStart, $contentLength)
  } else {
    ""
  }
  return @{
    Method = $requestLine[0].ToUpperInvariant()
    Path = $targetParts[0]
    Query = $query
    Headers = $headers
    Body = $body
  }
}

function Send-Json($stream, [int]$status, $payload) {
  $json = $payload | ConvertTo-Json -Depth 18 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $reason = switch ($status) {
    200 { "OK" }
    400 { "Bad Request" }
    401 { "Unauthorized" }
    403 { "Forbidden" }
    404 { "Not Found" }
    default { "Internal Server Error" }
  }
  $header = "HTTP/1.1 $status $reason`r`nContent-Type: application/json; charset=utf-8`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
  $stream.Write($headerBytes, 0, $headerBytes.Length)
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Flush()
}

function Get-ProcessNameForId([int]$processId) {
  if ($processId -le 0) { return "" }
  if ($script:processNames.ContainsKey($processId)) {
    return [string]$script:processNames[$processId]
  }
  $name = ""
  try {
    $name = [string](Get-Process -Id $processId -ErrorAction Stop).ProcessName
  } catch {
  }
  $script:processNames[$processId] = $name
  return $name
}

function Get-WindowRecords {
  $records = New-Object System.Collections.ArrayList
  $foreground = [HuiAgent.Native]::ForegroundHandle()
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $windows = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Children,
    [System.Windows.Automation.Condition]::TrueCondition
  )
  for ($index = 0; $index -lt $windows.Count -and $records.Count -lt 40; $index++) {
    try {
      $element = $windows.Item($index)
      if ($element.Current.IsOffscreen) { continue }
      $title = [string]$element.Current.Name
      if (-not $title.Trim()) { continue }
      $handle = [IntPtr]$element.Current.NativeWindowHandle
      $rect = if ($handle -ne [IntPtr]::Zero) {
        [HuiAgent.Native]::WindowRect($handle)
      } else {
        $element.Current.BoundingRectangle
      }
      if ($rect.IsEmpty -or $rect.Width -le 4 -or $rect.Height -le 4) { continue }
      $processId = [int]$element.Current.ProcessId
      $runtimeId = $element.GetRuntimeId() -join "."
      $windowId = if ($handle -ne [IntPtr]::Zero) {
        "hwnd-" + $handle.ToInt64().ToString("x")
      } else {
        "uia-" + $runtimeId
      }
      [void]$records.Add(@{
        Element = $element
        Handle = $handle
        Window = @{
          windowId = $windowId
          title = $title
          className = [string]$element.Current.ClassName
          processId = $processId
          processName = Get-ProcessNameForId $processId
          isForeground = $handle -ne [IntPtr]::Zero -and $handle -eq $foreground
          isVisible = if ($handle -ne [IntPtr]::Zero) {
            [HuiAgent.Native]::Visible($handle)
          } else {
            -not [bool]$element.Current.IsOffscreen
          }
          bounds = @{
            x = $rect.Left
            y = $rect.Top
            width = $rect.Width
            height = $rect.Height
          }
        }
      })
    } catch {
    }
  }
  return @($records | Sort-Object -Property @{ Expression = { if ($_.Window.isForeground) { 0 } else { 1 } } }, @{ Expression = { $_.Window.bounds.width }; Descending = $true })
}

function Assert-AllowedWindowRecords {
  param(
    [object[]]$Records = @(),
    [object]$Selected = $null,
    [string]$ActiveWindow = "",
    [string]$Scope = "window"
  )
  $pattern = '(?i)1password|bitwarden|keepass|lastpass|dashlane|password manager|\u51ED\u636E\u7BA1\u7406\u5668|\u94F6\u884C|\u7F51\u4E0A\u94F6\u884C|\bbank(?:ing)?\b|windows security|windows \u5B89\u5168\u4E2D\u5FC3|securityhealth|consent\.exe|lockapp\.exe|logonui\.exe|\u652F\u4ED8\u5B9D|alipay|paypal|\u5FAE\u4FE1\u652F\u4ED8|wechat pay'
  $securityPattern = '(?i)consent\.exe|lockapp\.exe|logonui\.exe|UAC|\u5B89\u5168\u684C\u9762'
  $candidates = if ($Scope -eq "screen") {
    @($Records | ForEach-Object { $_.Window })
  } elseif ($null -ne $Selected) {
    @($Selected.Window)
  } else {
    @()
  }
  foreach ($window in $candidates) {
    if ($null -eq $window) { continue }
    $identity = "$($window.title) $($window.processName) $($window.className) $ActiveWindow"
    if ($identity -notmatch $pattern) { continue }
    if ($identity -match $securityPattern) {
      throw "Stopped: the current window is the Windows secure desktop, UAC, or lock screen."
    }
    throw "Blocked: password manager, banking, payment, and Windows Security windows are off-limits."
  }
  if ($candidates.Count -eq 0 -and $ActiveWindow -match $pattern) {
    throw "Blocked: the foreground window belongs to a sensitive application."
  }
}

function Find-WindowRecord(
  [string]$Title = "",
  [string]$WindowId = "",
  [switch]$AllowMissing
) {
  $records = @(Get-WindowRecords)
  $selected = $null
  if ($WindowId) {
    $selected = $records | Where-Object { $_.Window.windowId -eq $WindowId } | Select-Object -First 1
  } elseif ($Title) {
    $selected = $records | Where-Object { $_.Window.title -eq $Title } | Select-Object -First 1
    if (-not $selected) {
      $selected = $records | Where-Object { $_.Window.title -like "*$Title*" } | Select-Object -First 1
    }
  } else {
    $selected = $records | Where-Object { $_.Window.isForeground } | Select-Object -First 1
    if (-not $selected) {
      $selected = $records | Where-Object { $_.Window.isVisible } | Select-Object -First 1
    }
    if (-not $selected -and $records.Count -gt 0) {
      $selected = $records | Select-Object -First 1
    }
  }
  if (-not $selected -and -not $AllowMissing) {
    $available = ($records | Select-Object -First 10 | ForEach-Object { $_.Window.title }) -join " / "
    throw "Window not found: $Title $WindowId. Available windows: $available"
  }
  return $selected
}

function Get-UiSignature($items) {
  $builder = New-Object System.Text.StringBuilder
  foreach ($item in $items) {
    [void]$builder.Append($item.role).Append("|")
    [void]$builder.Append($item.name).Append("|")
    [void]$builder.Append($item.value).Append("|")
    [void]$builder.Append([string]$item.focused).Append("`n")
  }
  $hash = [System.Security.Cryptography.SHA256]::Create().ComputeHash(
    [System.Text.Encoding]::UTF8.GetBytes($builder.ToString())
  )
  return ([BitConverter]::ToString($hash)).Replace("-", "").Substring(0, 16)
}

function Get-Observation {
  param(
    [string]$Scope = "window",
    [string]$WindowTitle = "",
    [string]$WindowId = "",
    [bool]$IncludeElements = $true
  )

  $records = @(Get-WindowRecords)
  $activeWindow = [HuiAgent.Native]::ForegroundTitle()
  $selected = $null
  $bounds = $null

  if ($Scope -eq "screen") {
    $bounds = [HuiAgent.Native]::VirtualScreen()
    $selected = $records | Where-Object { $_.Window.isForeground } | Select-Object -First 1
  } else {
    $selected = Find-WindowRecord -Title $WindowTitle -WindowId $WindowId
    $bounds = if ($selected.Handle -ne [IntPtr]::Zero) {
      [HuiAgent.Native]::WindowRect($selected.Handle)
    } else {
      [System.Drawing.Rectangle]::new(
        [int]$selected.Window.bounds.x,
        [int]$selected.Window.bounds.y,
        [int]$selected.Window.bounds.width,
        [int]$selected.Window.bounds.height
      )
    }
  }
  Assert-AllowedWindowRecords -Records $records -Selected $selected -ActiveWindow $activeWindow -Scope $Scope

  $captureBounds = [System.Drawing.Rectangle]::Intersect(
    $bounds,
    [HuiAgent.Native]::VirtualScreen()
  )
  if ($captureBounds.Width -le 0 -or $captureBounds.Height -le 0) {
    throw "The selected window is outside the visible desktop"
  }

  $snapshotId = "snap-" + [Guid]::NewGuid().ToString("N").Substring(0, 16)
  $snapshotToken = $snapshotId.Substring(5, 8)
  $elements = New-Object System.Collections.ArrayList
  $elementsById = @{}
  $candidates = New-Object System.Collections.ArrayList
  $elementsTruncated = $false

  if ($IncludeElements) {
    $root = if ($Scope -eq "screen") {
      [System.Windows.Automation.AutomationElement]::RootElement
    } else {
      $selected.Element
    }
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $stack = New-Object System.Collections.Stack
    $visited = 0
    $scanLimit = 12000
    $scanTimeoutMs = 4000
    $scanTimer = [System.Diagnostics.Stopwatch]::StartNew()
    $child = $walker.GetFirstChild($root)
    while ($null -ne $child) {
      $stack.Push($child)
      $child = $walker.GetNextSibling($child)
    }
    while ($stack.Count -gt 0) {
      if ($visited -ge $scanLimit -or $scanTimer.ElapsedMilliseconds -ge $scanTimeoutMs) {
        $elementsTruncated = $true
        break
      }
      $element = $stack.Pop()
      $visited += 1
      try {
        $child = $walker.GetFirstChild($element)
        while ($null -ne $child) {
          $stack.Push($child)
          $child = $walker.GetNextSibling($child)
        }
      } catch {
      }
      try {
        $rectangle = $element.Current.BoundingRectangle
        if ($rectangle.Width -le 0 -or $rectangle.Height -le 0 -or $rectangle.IsEmpty) { continue }
        if ($rectangle.Right -lt $captureBounds.Left -or $rectangle.Bottom -lt $captureBounds.Top -or
            $rectangle.Left -gt $captureBounds.Right -or $rectangle.Top -gt $captureBounds.Bottom) {
          continue
        }
        $role = [string]$element.Current.ControlType.ProgrammaticName.Replace("ControlType.", "")
        $name = [string]$element.Current.Name
        $value = ""
        try {
          $pattern = $null
          if ($element.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
            $value = [string]$pattern.Current.Value
          }
        } catch {
        }
        $score = 0
        if ($element.Current.HasKeyboardFocus) { $score += 1000 }
        if ($element.Current.IsEnabled) { $score += 10 }
        if ($name) { $score += 25 }
        if ($value) { $score += 20 }
        if ($role -match "Button|Edit|MenuItem|TabItem|ListItem|Hyperlink|ComboBox|CheckBox|RadioButton|TreeItem|Document|ToolBar|SplitButton") {
          $score += 40
        }
        if (-not $element.Current.IsOffscreen) { $score += 15 }
        $runtimeId = $element.GetRuntimeId() -join "."
        if (-not $runtimeId) { $runtimeId = "element-$index" }
        $elementId = "uia-$snapshotToken-$runtimeId"
        $descriptor = @{
          elementId = $elementId
          role = $role
          name = $name
          value = $value
          automationId = [string]$element.Current.AutomationId
          className = [string]$element.Current.ClassName
          enabled = [bool]$element.Current.IsEnabled
          offscreen = [bool]$element.Current.IsOffscreen
          focused = [bool]$element.Current.HasKeyboardFocus
          bounds = @{
            x = [Math]::Round(($rectangle.Left - $captureBounds.Left) / [Math]::Max(1, $captureBounds.Width), 4)
            y = [Math]::Round(($rectangle.Top - $captureBounds.Top) / [Math]::Max(1, $captureBounds.Height), 4)
            width = [Math]::Round($rectangle.Width / [Math]::Max(1, $captureBounds.Width), 4)
            height = [Math]::Round($rectangle.Height / [Math]::Max(1, $captureBounds.Height), 4)
          }
        }
        [void]$candidates.Add([pscustomobject]@{
          Score = $score
          Data = $descriptor
          Element = $element
        })
      } catch {
      }
    }
  }

  $selectedCandidates = @(
    $candidates |
      Sort-Object -Property Score -Descending |
      Select-Object -First $script:maxElements
  )
  foreach ($candidate in $selectedCandidates) {
    [void]$elements.Add($candidate.Data)
    $elementsById[$candidate.Data.elementId] = $candidate.Element
  }

  [int]$width = 0
  [int]$height = 0
  $screenshot = [HuiAgent.Native]::CaptureJpeg(
    $captureBounds,
    78,
    1600,
    [ref]$width,
    [ref]$height
  )
  $capturedAt = (Get-Date).ToUniversalTime().ToString("o")
  $activeWindow = if ($selected -and $selected.Window.title) {
    [string]$selected.Window.title
  } else {
    $activeWindow
  }

  $snapshot = @{
    id = $snapshotId
    scope = $Scope
    windowTitle = if ($selected) { [string]$selected.Window.title } else { "" }
    windowId = if ($selected) { [string]$selected.Window.windowId } else { "" }
    bounds = $captureBounds
    elements = $elementsById
    signature = Get-UiSignature $elements
    activeWindow = $activeWindow
    createdAt = Get-Date
  }
  $script:snapshots[$snapshotId] = $snapshot
  [void]$script:snapshotOrder.Add($snapshotId)
  while ($script:snapshotOrder.Count -gt 10) {
    $expired = [string]$script:snapshotOrder[0]
    [void]$script:snapshotOrder.RemoveAt(0)
    $script:snapshots.Remove($expired)
  }

  return @{
    ok = $true
    snapshotId = $snapshotId
    scope = $Scope
    activeWindow = $activeWindow
    window = if ($selected) { $selected.Window } else { $null }
    windows = @($records | ForEach-Object { $_.Window })
    elementCount = $candidates.Count
    elementsTruncated = $elementsTruncated -or $candidates.Count -gt $elements.Count
    elements = @($elements)
    data = $screenshot
    mimeType = "image/jpeg"
    width = $width
    height = $height
    capturedAt = $capturedAt
  }
}

function New-Frame {
  $now = [DateTime]::UtcNow
  if (
    $script:frameCheckAt -eq [DateTime]::MinValue -or
    ($now - $script:frameCheckAt).TotalMilliseconds -ge 500
  ) {
    $script:frameCheckRecords = @(Get-WindowRecords)
    $script:frameCheckActive = [HuiAgent.Native]::ForegroundTitle()
    Assert-AllowedWindowRecords -Records $script:frameCheckRecords -ActiveWindow $script:frameCheckActive -Scope "screen"
    $script:frameCheckAt = $now
  }
  $records = $script:frameCheckRecords
  $activeWindow = $script:frameCheckActive
  $bounds = [HuiAgent.Native]::VirtualScreen()
  [int]$width = 0
  [int]$height = 0
  $data = [HuiAgent.Native]::CaptureJpeg(
    $bounds,
    65,
    1280,
    [ref]$width,
    [ref]$height
  )
  return @{
    ok = $true
    data = $data
    mimeType = "image/jpeg"
    width = $width
    height = $height
    capturedAt = (Get-Date).ToUniversalTime().ToString("o")
    activeWindow = $activeWindow
    windows = @($records | ForEach-Object { $_.Window })
  }
}

function Get-VirtualKey([string]$key) {
  $normalized = $key.Trim().ToUpperInvariant()
  $aliases = @{
    "ENTER" = "ENTER"; "RETURN" = "ENTER"; "ESC" = "ESCAPE"; "ESCAPE" = "ESCAPE"
    "TAB" = "TAB"; "SPACE" = "SPACE"; "BACKSPACE" = "BACK"; "DELETE" = "DELETE"
    "HOME" = "HOME"; "END" = "END"; "PAGEUP" = "PRIOR"; "PAGEDOWN" = "NEXT"
    "UP" = "UP"; "DOWN" = "DOWN"; "LEFT" = "LEFT"; "RIGHT" = "RIGHT"
    "CTRL" = "CONTROL"; "CONTROL" = "CONTROL"; "ALT" = "MENU"; "SHIFT" = "SHIFT"
    "WIN" = "LWIN"; "WINDOWS" = "LWIN"
  }
  if ($aliases.ContainsKey($normalized)) { $normalized = $aliases[$normalized] }
  if ($normalized -match "^F([1-9]|1[0-2])$") { return [byte](0x6F + [int]$Matches[1]) }
  try {
    return [byte][int][System.Windows.Forms.Keys]$normalized
  } catch {
    throw "Unknown key: $key"
  }
}

function Wait-ForWindow([string]$Title, [int]$TimeoutMs = 10000) {
  $deadline = (Get-Date).AddMilliseconds([Math]::Max(0, $TimeoutMs))
  while ((Get-Date) -lt $deadline) {
    $record = Find-WindowRecord -Title $Title -AllowMissing
    if ($record) { return $record }
    Start-Sleep -Milliseconds 250
  }
  return $null
}

function Get-ElementFromSnapshot($Snapshot, [string]$ElementId) {
  if (-not $Snapshot) {
    throw "Element is no longer available. Call computer_observe first."
  }
  if (-not $ElementId) { return $null }
  if ($Snapshot.elements.ContainsKey($ElementId)) {
    return $Snapshot.elements[$ElementId]
  }
  throw "Element $ElementId is stale or belongs to another snapshot. Call computer_observe again."
}

function Invoke-OneAction($action, $snapshot, $results) {
  $bounds = if ($snapshot) { $snapshot.bounds } else { [HuiAgent.Native]::VirtualScreen() }
  $detail = ""

  switch ([string]$action.type) {
    "launch" {
      $arguments = @()
      if ($action.args) { $arguments = @($action.args | ForEach-Object { [string]$_ }) }
      $path = [string]$action.path
      if ($path -match "^(https?://|shell:)") {
        Start-Process -FilePath $path | Out-Null
      } else {
        Start-Process -FilePath $path -ArgumentList $arguments | Out-Null
      }
      if ($action.waitForWindow) {
        $timeout = if ($null -ne $action.timeoutMs) { [int]$action.timeoutMs } else { 10000 }
        $record = Wait-ForWindow ([string]$action.waitForWindow) $timeout
        if (-not $record) { throw "Window did not appear: $($action.waitForWindow)" }
        $detail = "window=$($record.Window.title)"
      } else {
        Start-Sleep -Milliseconds 400
      }
    }
    "focus" {
      if ($action.elementId) {
        $element = Get-ElementFromSnapshot $snapshot ([string]$action.elementId)
        $element.SetFocus()
        $detail = "element=$($action.elementId)"
      } else {
        $record = Find-WindowRecord -Title ([string]$action.title) -WindowId ([string]$action.windowId)
        [HuiAgent.Native]::FocusWindow($record.Handle) | Out-Null
        $detail = "window=$($record.Window.title)"
      }
    }
    "bring_to_front" {
      $record = Find-WindowRecord -Title ([string]$action.title) -WindowId ([string]$action.windowId)
      [HuiAgent.Native]::FocusWindow($record.Handle) | Out-Null
      $detail = "window=$($record.Window.title)"
    }
    "click" {
      $button = if ($action.button) { [string]$action.button } else { "left" }
      $count = if ($action.clickCount) { [int]$action.clickCount } else { 1 }
      if ($action.elementId) {
        $element = Get-ElementFromSnapshot $snapshot ([string]$action.elementId)
        if ($button -eq "left" -and $count -eq 1) {
          try {
            $pattern = $null
            if ($element.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
              $pattern.Invoke()
              $detail = "element=$($action.elementId) invoke"
              break
            }
          } catch {
          }
        }
        $rectangle = $element.Current.BoundingRectangle
        $x = [int]($rectangle.Left + $rectangle.Width / 2)
        $y = [int]($rectangle.Top + $rectangle.Height / 2)
        [HuiAgent.Native]::ClickAt($x, $y, $button, $count)
        $detail = "element=$($action.elementId) at=$x,$y"
      } elseif ($null -ne $action.x -and $null -ne $action.y) {
        [HuiAgent.Native]::ClickInRect($bounds, [double]$action.x, [double]$action.y, $button, $count)
        $detail = "coords=$($action.x),$($action.y)"
      } else {
        throw "Element is no longer available. Call computer_observe again."
      }
    }
    "move" {
      [HuiAgent.Native]::MoveInRect($bounds, [double]$action.x, [double]$action.y)
      $detail = "coords=$($action.x),$($action.y)"
    }
    "type" {
      [HuiAgent.Native]::TypeText([string]$action.text)
      $detail = "characters=$(([string]$action.text).Length)"
    }
    "key" {
      $modifiers = @()
      if ($action.modifiers) { $modifiers = @($action.modifiers) }
      $keys = @()
      foreach ($modifier in $modifiers) { $keys += Get-VirtualKey ([string]$modifier) }
      $keys += Get-VirtualKey ([string]$action.key)
      foreach ($key in $keys) { [HuiAgent.Native]::Key($key, $false) }
      [array]::Reverse($keys)
      foreach ($key in $keys) { [HuiAgent.Native]::Key($key, $true) }
      $detail = "key=$($action.key)"
    }
    "scroll" {
      $x = if ($null -ne $action.x) { [double]$action.x } else { 0.5 }
      $y = if ($null -ne $action.y) { [double]$action.y } else { 0.5 }
      [HuiAgent.Native]::ScrollInRect(
        $bounds,
        $x,
        $y,
        [int]$action.amount,
        (([string]$action.direction) -eq "horizontal")
      )
      $detail = "amount=$($action.amount)"
    }
    "drag" {
      [HuiAgent.Native]::DragInRect(
        $bounds,
        [double]$action.fromX,
        [double]$action.fromY,
        [double]$action.toX,
        [double]$action.toY,
        [string]$action.button
      )
      $detail = "drag"
    }
    "wait" {
      Start-Sleep -Milliseconds ([int]$action.ms)
      $detail = "ms=$($action.ms)"
    }
    "wait_for_window" {
      $timeout = if ($null -ne $action.timeoutMs) { [int]$action.timeoutMs } else { 10000 }
      $record = Wait-ForWindow ([string]$action.title) $timeout
      if (-not $record) { throw "Window did not appear: $($action.title)" }
      $detail = "window=$($record.Window.title)"
    }
    "open_url" {
      Start-Process -FilePath ([string]$action.url) | Out-Null
      Start-Sleep -Milliseconds 500
      $detail = "url=$($action.url)"
    }
    "read_clipboard" {
      $text = [string][System.Windows.Forms.Clipboard]::GetText()
      if ($text.Length -gt 4000) { $text = $text.Substring(0, 4000) + "..." }
      $detail = "clipboard=$text"
    }
    "write_clipboard" {
      [System.Windows.Forms.Clipboard]::SetText([string]$action.text)
      $detail = "characters=$(([string]$action.text).Length)"
    }
    default {
      throw "Unsupported action: $($action.type)"
    }
  }
  [void]$results.Add($detail)
}

function Invoke-Actions([string]$body) {
  $payload = $body | ConvertFrom-Json
  if (-not $payload.actions -or @($payload.actions).Count -lt 1) { throw "No actions supplied" }
  if (@($payload.actions).Count -gt 10) { throw "At most 10 actions are allowed" }

  $snapshot = $null
  if ($payload.snapshotId) {
    $requestedSnapshotId = [string]$payload.snapshotId
    if (-not $script:snapshots.ContainsKey($requestedSnapshotId)) {
      throw "Snapshot is stale or unknown. Call computer_observe again."
    }
    $snapshot = $script:snapshots[$requestedSnapshotId]
  } else {
    $captured = Get-Observation -Scope "window" -IncludeElements $true
    $capturedId = [string]$captured.snapshotId
    $snapshot = $script:snapshots[$capturedId]
  }

  $results = New-Object System.Collections.ArrayList
  $failure = $null
  $index = 0
  try {
    foreach ($action in @($payload.actions)) {
      $index += 1
      Invoke-OneAction $action $snapshot $results
      Start-Sleep -Milliseconds 100
    }
  } catch {
    $failure = "Step $index failed: $($_.Exception.Message)"
  }

  try {
    $after = Get-Observation -Scope "window" -IncludeElements $true
  } catch {
    $after = @{
      ok = $false
      snapshotId = $snapshot.id
      scope = "window"
      activeWindow = [HuiAgent.Native]::ForegroundTitle()
      window = $null
      windows = @()
      elementCount = 0
      elementsTruncated = $false
      elements = @()
      data = $null
    }
    if (-not $failure) { $failure = "Actions ran, but the post-action window state could not be read: $($_.Exception.Message)" }
  }

  $afterSnapshotId = [string]$after.snapshotId
  $afterSignature = if ($afterSnapshotId -and $script:snapshots.ContainsKey($afterSnapshotId)) {
    $script:snapshots[$afterSnapshotId].signature
  } else {
    ""
  }
  $windowChanged = [string]$snapshot.activeWindow -ne [string]$after.activeWindow
  $uiChanged = [string]$snapshot.signature -ne [string]$afterSignature
  $detail = "Executed $index action(s). A fresh post-action snapshot is included."
  if ($results.Count -gt 0) { $detail += " Steps: " + (($results | ForEach-Object { [string]$_ }) -join "; ") }
  if ($windowChanged) { $detail += " The active window changed." }
  if (-not $uiChanged) { $detail += " No UI element change was detected; inspect the screenshot before continuing." }

  $after.verification = @{
    beforeWindow = [string]$snapshot.activeWindow
    afterWindow = [string]$after.activeWindow
    windowChanged = $windowChanged
    uiChanged = $uiChanged
    needsObservation = [bool]$failure
    detail = $detail
  }
  if ($failure) {
    $after.ok = $false
    $after.error = $failure
  }
  return $after
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $Port)
$listener.Start()
Write-Log "Bridge listening on port $Port"

while ($true) {
  $client = $null
  try {
    $client = $listener.AcceptTcpClient()
    $client.ReceiveTimeout = 20000
    $stream = $client.GetStream()
    $remote = [string]$client.Client.RemoteEndPoint.Address
    if (-not (Test-AllowedRemote $remote)) {
      Send-Json $stream 403 @{ ok = $false; error = "Remote address is not allowed" }
      continue
    }
    $request = Get-HttpRequest $stream
    $authorization = [string]$request.Headers["authorization"]
    if ($authorization -cne "Bearer $script:token") {
      Send-Json $stream 401 @{ ok = $false; error = "Unauthorized" }
      continue
    }
    if ($request.Path -eq "/health") {
      Send-Json $stream 200 @{ ok = $true; activeWindow = [HuiAgent.Native]::ForegroundTitle() }
      continue
    }
    switch ("$($request.Method) $($request.Path)") {
      "GET /frame" {
        Send-Json $stream 200 (New-Frame)
      }
      "GET /observe" {
        try {
          $scope = if ([string]$request.Query["scope"] -eq "screen") { "screen" } else { "window" }
          $includeElements = [string]$request.Query["includeElements"] -ne "false"
          $observation = Get-Observation `
            -Scope $scope `
            -WindowTitle ([string]$request.Query["windowtitle"]) `
            -WindowId ([string]$request.Query["windowid"]) `
            -IncludeElements $includeElements
          Send-Json $stream 200 $observation
        } catch {
          Send-Json $stream 200 @{ ok = $false; error = $_.Exception.Message }
        }
      }
      "POST /act" {
        try {
          Send-Json $stream 200 (Invoke-Actions $request.Body)
        } catch {
          try {
            $observation = Get-Observation -Scope "window" -IncludeElements $true
            $observation.ok = $false
            $observation.error = $_.Exception.Message
            Send-Json $stream 200 $observation
          } catch {
            Send-Json $stream 200 @{ ok = $false; error = $_.Exception.Message }
          }
        }
      }
      default {
        Send-Json $stream 404 @{ ok = $false; error = "Not found" }
      }
    }
  } catch {
    Write-Log ("Bridge request failed: " + $_.Exception.Message)
  } finally {
    if ($client) { $client.Close() }
  }
}
