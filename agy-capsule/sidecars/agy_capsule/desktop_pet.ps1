$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class AgyPetNative {
    public const int SW_SHOW = 5;
    public const int SW_MINIMIZE = 6;
    public const int SW_RESTORE = 9;
    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOPMOST = 0x00000008L;
    private const long WS_EX_TOOLWINDOW = 0x00000080L;
    private const uint GW_OWNER = 4;
    private const int DWMWA_CLOAKED = 14;
    private static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
    private static readonly IntPtr HWND_NOTOPMOST = new IntPtr(-2);
    private const uint SWP_NOMOVE = 0x0002;
    private const uint SWP_NOSIZE = 0x0001;
    private const uint SWP_SHOWWINDOW = 0x0040;

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool AllowSetForegroundWindow(int dwProcessId);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr64(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", EntryPoint="GetWindowLongW")] private static extern int GetWindowLong32(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();

    private static long GetExStyle(IntPtr hWnd) {
        return IntPtr.Size == 8 ? GetWindowLongPtr64(hWnd, GWL_EXSTYLE).ToInt64() : GetWindowLong32(hWnd, GWL_EXSTYLE);
    }

    private static bool IsCloaked(IntPtr hWnd) {
        int cloaked = 0;
        return DwmGetWindowAttribute(hWnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked != 0;
    }

    private static string ReadClass(IntPtr hWnd) {
        var sb = new StringBuilder(128);
        GetClassName(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }

    private static string ReadTitle(IntPtr hWnd) {
        var sb = new StringBuilder(256);
        GetWindowText(hWnd, sb, sb.Capacity);
        return sb.ToString();
    }

    public static IntPtr FindTargetWindow(uint[] targetPids, IntPtr ignoreHwnd) {
        var pidSet = new HashSet<uint>(targetPids ?? new uint[0]);
        IntPtr bestVisibleChrome = IntPtr.Zero;
        IntPtr bestAnyChrome = IntPtr.Zero;
        IntPtr bestFallback = IntPtr.Zero;

        EnumWindows((h, l) => {
            if (h == ignoreHwnd) return true;
            if (GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
            long ex = GetExStyle(h);
            if ((ex & WS_EX_TOOLWINDOW) != 0) return true;

            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (!pidSet.Contains(pid)) return true;

            string cls = ReadClass(h);
            string title = ReadTitle(h);
            bool vis = IsWindowVisible(h);
            bool icon = IsIconic(h);

            if (cls == "Chrome_WidgetWin_1" && !string.IsNullOrWhiteSpace(title)) {
                if ((vis || icon) && bestVisibleChrome == IntPtr.Zero) bestVisibleChrome = h;
                if (bestAnyChrome == IntPtr.Zero) bestAnyChrome = h;
            } else if ((vis || icon) && !string.IsNullOrWhiteSpace(title) && bestFallback == IntPtr.Zero) {
                bestFallback = h;
            }
            return true;
        }, IntPtr.Zero);

        if (bestVisibleChrome != IntPtr.Zero) return bestVisibleChrome;
        if (bestAnyChrome != IntPtr.Zero) return bestAnyChrome;
        return bestFallback;
    }

    public static bool IsTopNormalWindow(IntPtr target, IntPtr ignoreHwnd) {
        if (target == IntPtr.Zero || !IsWindowVisible(target) || IsIconic(target) || IsCloaked(target)) {
            return false;
        }
        bool isTop = false;
        EnumWindows((h, l) => {
            if (h == ignoreHwnd) return true;
            if (!IsWindowVisible(h) || IsIconic(h) || IsCloaked(h)) return true;
            if (GetWindow(h, GW_OWNER) != IntPtr.Zero) return true;
            long ex = GetExStyle(h);
            if ((ex & (WS_EX_TOPMOST | WS_EX_TOOLWINDOW)) != 0) return true;
            string cls = ReadClass(h);
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Windows.UI.Core.CoreWindow") return true;
            RECT r;
            if (!GetWindowRect(h, out r) || (r.Right - r.Left) <= 10 || (r.Bottom - r.Top) <= 10) return true;

            isTop = (h == target);
            return false; // Stop at the first visible normal window in Z-order.
        }, IntPtr.Zero);
        return isTop;
    }

    public static bool FocusWindow(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return false;
        uint targetPid;
        uint targetThread = GetWindowThreadProcessId(hWnd, out targetPid);
        AllowSetForegroundWindow((int)targetPid);

        if (IsIconic(hWnd)) {
            ShowWindow(hWnd, SW_RESTORE);
        } else if (!IsWindowVisible(hWnd)) {
            ShowWindow(hWnd, SW_SHOW);
        }

        IntPtr fg = GetForegroundWindow();
        uint curThread = GetCurrentThreadId();
        uint unused;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out unused) : 0;
        bool attFg = false, attTarget = false;
        try {
            if (fgThread != 0 && fgThread != curThread) attFg = AttachThreadInput(curThread, fgThread, true);
            if (targetThread != 0 && targetThread != curThread && targetThread != fgThread) attTarget = AttachThreadInput(curThread, targetThread, true);
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
            if (GetForegroundWindow() != hWnd) {
                SetWindowPos(hWnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                SetWindowPos(hWnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                SetForegroundWindow(hWnd);
            }
        } finally {
            if (attTarget) AttachThreadInput(curThread, targetThread, false);
            if (attFg) AttachThreadInput(curThread, fgThread, false);
        }
        return GetForegroundWindow() == hWnd || IsWindowVisible(hWnd);
    }

    public static void MinimizeWindow(IntPtr hWnd) {
        if (hWnd != IntPtr.Zero) ShowWindow(hWnd, SW_MINIMIZE);
    }
}
'@

# These streams are private pipes to server.mjs. Use explicit UTF-8 on PowerShell 5.1.
$utf8 = [Text.UTF8Encoding]::new($false)
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8)
$writer.AutoFlush = $true
function Send-PetAction($data) {
    try { $writer.WriteLine((ConvertTo-Json -InputObject $data -Compress)) } catch { if ($win.IsVisible) { $win.Close() } }
}

function Get-AntigravityWindowHandle {
    $myHandle = [System.Windows.Interop.WindowInteropHelper]::new($win).Handle
    $pids = [uint32[]]@(Get-Process -Name 'Antigravity' -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
    if ($pids.Length -gt 0) {
        $hwnd = [AgyPetNative]::FindTargetWindow($pids, $myHandle)
        if ($hwnd -ne [IntPtr]::Zero) { return $hwnd }
    }
    $fallback = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
        $_.MainWindowHandle -ne [IntPtr]::Zero -and
        $_.MainWindowHandle -ne $myHandle -and
        $_.MainWindowTitle -match 'Antigravity' -and
        $_.ProcessName -notin @('powershell', 'pwsh', 'WindowsTerminal', 'explorer')
    })
    if ($fallback.Count -gt 0) { return $fallback[0].MainWindowHandle }
    return [IntPtr]::Zero
}

function Focus-AntigravityWindow([bool]$allowToggle = $false) {
    $myHandle = [System.Windows.Interop.WindowInteropHelper]::new($win).Handle
    $hwnd = Get-AntigravityWindowHandle
    if ($hwnd -eq [IntPtr]::Zero) { return 'missing' }
    if ($allowToggle -and [AgyPetNative]::IsTopNormalWindow($hwnd, $myHandle)) {
        [AgyPetNative]::MinimizeWindow($hwnd)
        return 'minimized'
    }
    if ([AgyPetNative]::FocusWindow($hwnd)) { return 'focused' }
    return 'missing'
}

# Follow Windows' app theme. Colours are filled into the XAML below.
$light = $true
try { $light = [int](Get-ItemPropertyValue -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme) -ne 0 } catch { }
$theme = if ($light) {
    @{
        SURFACE='#FFFFFF'; TEXT='#18181B'; SUB='#71717A'; PLACEHOLDER='#A1A1AA'
        LINE='#14000000'; HOVER='#0E000000'; FIELD='#F4F4F5'
        SEND_BG='#18181B'; SEND_DISABLED='#B7CBE8'; SEND_FG='#FFFFFF'
        MENU_BG='#FFFFFF'; SHADOW='0.15'
    }
} else {
    @{
        SURFACE='#27272C'; TEXT='#F4F4F6'; SUB='#A1A1AA'; PLACEHOLDER='#71717A'
        LINE='#22FFFFFF'; HOVER='#1AFFFFFF'; FIELD='#323238'
        SEND_BG='#F4F4F6'; SEND_DISABLED='#454C59'; SEND_FG='#18181B'
        MENU_BG='#2C2C32'; SHADOW='0.45'
    }
}

$xamlTemplate = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="agy-capsule Desktop Pet" WindowStyle="None" ResizeMode="NoResize"
        SizeToContent="WidthAndHeight" AllowsTransparency="True" Background="Transparent"
        Topmost="True" ShowInTaskbar="False" ShowActivated="False"
        FontFamily="Segoe UI Variable Text, Segoe UI, Microsoft YaHei UI" TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <DropShadowEffect x:Key="Lift" BlurRadius="22" ShadowDepth="4" Direction="270" Opacity="@@SHADOW@@" Color="#000000"/>
    <Style x:Key="PillActionButton" TargetType="Button">
      <Setter Property="Width" Value="42"/>
      <Setter Property="Height" Value="36"/>
      <Setter Property="Foreground" Value="@@TEXT@@"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Focusable" Value="True"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Back" Background="Transparent" CornerRadius="18">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Back" Property="Background" Value="@@HOVER@@"/></Trigger>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="Back" Property="Background" Value="@@HOVER@@"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter Property="Opacity" Value="0.35"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="SendButton" TargetType="Button">
      <Setter Property="Width" Value="32"/>
      <Setter Property="Height" Value="32"/>
      <Setter Property="Foreground" Value="@@SEND_FG@@"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="Back" Background="@@SEND_BG@@" CornerRadius="16">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="Back" Property="Opacity" Value="0.86"/></Trigger>
              <Trigger Property="IsEnabled" Value="False">
                <Setter TargetName="Back" Property="Background" Value="@@SEND_DISABLED@@"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <StackPanel Margin="22,18,22,22">
    <!-- Top status bubble, centered directly above the character. -->
    <Border Name="Bubble" Background="@@SURFACE@@" CornerRadius="22" Padding="18,10,20,11" MaxWidth="260"
            HorizontalAlignment="Center" Margin="0,0,0,8" BorderBrush="@@LINE@@" BorderThickness="1"
            Effect="{StaticResource Lift}">
      <StackPanel>
        <TextBlock Name="Title" Foreground="@@TEXT@@" FontSize="14" FontWeight="SemiBold" TextTrimming="CharacterEllipsis"/>
        <StackPanel Orientation="Horizontal" Margin="0,3,0,0">
          <Ellipse Name="StatusDot" Width="8" Height="8" Margin="0,1,7,0" VerticalAlignment="Center"/>
          <TextBlock Name="Status" Foreground="@@SUB@@" FontSize="13" TextTrimming="CharacterEllipsis"/>
        </StackPanel>
      </StackPanel>
    </Border>
    <!-- Near-invisible fill bridges the gap between the character and bottom pill so hover stays continuous. -->
    <StackPanel Background="#01000000" HorizontalAlignment="Center">
      <Border Name="Face" Width="84" Height="84" HorizontalAlignment="Center" Background="Transparent"
              Focusable="True" Cursor="Hand">
        <Border.ContextMenu>
          <ContextMenu Name="PetMenu">
            <MenuItem Name="MenuOpen"/>
            <MenuItem Name="MenuFollow"/>
            <Separator/>
            <MenuItem Name="MenuHide"/>
          </ContextMenu>
        </Border.ContextMenu>
        <Grid>
          <Border Name="Placeholder" Background="@@FIELD@@" CornerRadius="24" Margin="12">
            <TextBlock Text="&#x25C6;" FontSize="39" Foreground="#8A6CF0" HorizontalAlignment="Center" VerticalAlignment="Center"/>
          </Border>
          <Image Name="Sprite" Stretch="Uniform" RenderOptions.BitmapScalingMode="NearestNeighbor"/>
        </Grid>
      </Border>
      <!-- Bottom dock: either the compact single-button pill (p1) or the expanded input bar (p2). -->
      <Grid Margin="0,8,0,0" HorizontalAlignment="Center">
        <!-- Compact pill: single New Chat button -->
        <Border Name="Toolbar" Background="@@SURFACE@@" CornerRadius="22" Padding="8,4" HorizontalAlignment="Center"
                BorderBrush="@@LINE@@" BorderThickness="1" Effect="{StaticResource Lift}" Opacity="0" IsHitTestVisible="False">
          <Button Name="Compose" Style="{StaticResource PillActionButton}">
            <Canvas Width="18" Height="18">
              <Path Data="M 10,3 L 4.5,3 C 3.4,3 2.5,3.9 2.5,5 L 2.5,13.5 C 2.5,14.6 3.4,15.5 4.5,15.5 L 13,15.5 C 14.1,15.5 15,14.6 15,13.5 L 15,8"
                    Stroke="{Binding Foreground, RelativeSource={RelativeSource AncestorType=Button}}"
                    StrokeThickness="1.7" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
              <Path Data="M 13.8,2.2 L 15.8,4.2 L 9.2,10.8 L 6.7,11.3 L 7.2,8.8 Z"
                    Stroke="{Binding Foreground, RelativeSource={RelativeSource AncestorType=Button}}"
                    StrokeThickness="1.6" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
            </Canvas>
          </Button>
        </Border>
        <!-- Expanded Codex-style pill composer -->
        <Border Name="Composer" Width="340" Visibility="Collapsed" HorizontalAlignment="Center"
                Background="@@SURFACE@@" BorderBrush="@@LINE@@" BorderThickness="1" CornerRadius="24"
                Padding="18,7,8,7" Effect="{StaticResource Lift}">
          <Grid>
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <Grid Grid.Column="0" VerticalAlignment="Center" Margin="0,0,10,0">
              <TextBlock Name="PromptHint" Foreground="@@PLACEHOLDER@@" FontSize="14" VerticalAlignment="Center"
                         Margin="2,0,0,0" IsHitTestVisible="False"/>
              <TextBox Name="Prompt" MinHeight="26" MaxHeight="110" MaxLength="4000" AcceptsReturn="True" TextWrapping="Wrap"
                       VerticalScrollBarVisibility="Auto" VerticalContentAlignment="Center"
                       Background="Transparent" BorderThickness="0" Foreground="@@TEXT@@"
                       CaretBrush="@@TEXT@@" FontSize="14" Padding="0,2" AutomationProperties.Name="First message"/>
            </Grid>
            <Button Name="Send" Grid.Column="1" Style="{StaticResource SendButton}" VerticalAlignment="Bottom">
              <Canvas Width="14" Height="14">
                <Path Data="M 7,11.5 L 7,2.5 M 3.2,6.3 L 7,2.5 L 10.8,6.3"
                      Stroke="{Binding Foreground, RelativeSource={RelativeSource AncestorType=Button}}"
                      StrokeThickness="1.8" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
              </Canvas>
            </Button>
          </Grid>
        </Border>
      </Grid>
    </StackPanel>
    <!-- Subtle status/error pill shown only when sending or reporting an issue -->
    <Border Name="NoticeBar" Visibility="Collapsed" HorizontalAlignment="Center" Margin="0,8,0,0"
            Background="@@SURFACE@@" BorderBrush="@@LINE@@" BorderThickness="1" CornerRadius="14"
            Padding="12,5" MaxWidth="340" Effect="{StaticResource Lift}">
      <TextBlock Name="Feedback" Foreground="@@SUB@@" FontSize="12" TextWrapping="Wrap" TextAlignment="Center"/>
    </Border>
  </StackPanel>
</Window>
'@
$xamlText = $xamlTemplate
foreach ($key in $theme.Keys) { $xamlText = $xamlText.Replace('@@' + $key + '@@', $theme[$key]) }
[xml]$xaml = $xamlText
$win = [System.Windows.Markup.XamlReader]::Load([System.Xml.XmlNodeReader]::new($xaml))
$face = $win.FindName('Face')
$sprite = $win.FindName('Sprite')
$placeholder = $win.FindName('Placeholder')
$bubble = $win.FindName('Bubble')
$title = $win.FindName('Title')
$status = $win.FindName('Status')
$statusDot = $win.FindName('StatusDot')
$toolbar = $win.FindName('Toolbar')
$composer = $win.FindName('Composer')
$prompt = $win.FindName('Prompt')
$promptHint = $win.FindName('PromptHint')
$compose = $win.FindName('Compose')
$send = $win.FindName('Send')
$noticeBar = $win.FindName('NoticeBar')
$feedback = $win.FindName('Feedback')
$menuOpen = $win.FindName('MenuOpen')
$menuFollow = $win.FindName('MenuFollow')
$menuHide = $win.FindName('MenuHide')

$strings = @{
    en = @{
        idle='Idle'; unknown='Checking…'; queued='Queued'; running='Working'; thinking='Thinking'; streaming='Generating'; waiting='Waiting'; completed='Done'; failed='Something went wrong'; interrupted='Stopped'
        send='Send (Enter)'; compose='New chat'; open='Open Antigravity'; follow='Follow selected chat'; hide='Hide pet'; target='Project · '; current='Current chat'; hint='Start a new chat'
        faceTip='Click to open Antigravity · Drag to move'
        noProject='Open the agy-capsule sidebar in a project to set the target.'
        sending='Starting a chat…'; unconfirmed='Could not confirm the send. Check Antigravity before trying again.'
        projectChanged='The project changed. Check the target and send again.'
        invalidPrompt='Enter a message first.'
        openUnavailable='Could not open Antigravity.'
    }
    'zh-CN' = @{
        idle='空闲'; unknown='正在确认…'; queued='排队中'; running='正在工作'; thinking='正在思考'; streaming='正在输出'; waiting='等待中'; completed='已完成'; failed='出错了'; interrupted='已中断'
        send='发送（Enter）'; compose='新建对话'; open='打开 Antigravity'; follow='跟随当前对话'; hide='隐藏桌宠'; target='项目 · '; current='当前对话'; hint='开始新聊天'
        faceTip='点击打开 Antigravity · 拖动移动位置'
        noProject='请在项目中打开 agy-capsule 侧栏，以确定发送目标。'
        sending='正在新建对话…'; unconfirmed='未能确认消息是否发出，请先到 Antigravity 检查。'
        projectChanged='项目已切换，请确认目标后再发送。'
        invalidPrompt='请先输入消息。'
        openUnavailable='未能打开 Antigravity 窗口。'
    }
    'zh-TW' = @{
        idle='閒置'; unknown='正在確認…'; queued='排隊中'; running='正在工作'; thinking='正在思考'; streaming='正在輸出'; waiting='等待中'; completed='已完成'; failed='出錯了'; interrupted='已中斷'
        send='傳送（Enter）'; compose='新增對話'; open='開啟 Antigravity'; follow='跟隨目前對話'; hide='隱藏桌寵'; target='專案 · '; current='目前對話'; hint='開始新聊天'
        faceTip='點擊開啟 Antigravity · 拖曳移動位置'
        noProject='請在專案中開啟 agy-capsule 側欄，以選定傳送目標。'
        sending='正在新增對話…'; unconfirmed='無法確認訊息是否送出，請先到 Antigravity 檢查。'
        projectChanged='專案已切換，請確認目標後再傳送。'
        invalidPrompt='請先輸入訊息。'
        openUnavailable='無法開啟 Antigravity 視窗。'
    }
}
$script:labels = $strings.en
$script:view = @{state='idle'; projectId=''; canOpen=$false; pinned=$false}
$script:busy = $false
$script:notice = ''
$script:parentClosed = $false
$script:dragStart = $null
$script:focusedLocally = $false

$assets = Join-Path $PSScriptRoot 'pet-assets'
$frameCache = @{}
$script:frames = @()
$script:frameIndex = 0
$script:drawnState = ''
$frameTimer = [System.Windows.Threading.DispatcherTimer]::new()
$frameTimer.Interval = [TimeSpan]::FromMilliseconds(83)
function Read-Frame($file) {
    $image = [System.Windows.Media.Imaging.BitmapImage]::new()
    $image.BeginInit()
    $image.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $image.UriSource = [Uri]::new($file)
    $image.EndInit()
    $image.Freeze()
    return $image
}
function Show-Sprite([string]$state) {
    if ($script:drawnState -eq $state) { return }
    $script:drawnState = $state
    $frameTimer.Stop()
    if (-not $frameCache.ContainsKey($state)) {
        $files = @(Get-ChildItem -LiteralPath $assets -Filter "$state-*.png" -File -ErrorAction SilentlyContinue |
            Where-Object Name -Match ('^' + $state + '-[0-9]{2}\.png$') | Sort-Object Name)
        if ($files.Count -eq 0) {
            $files = @(Get-Item -LiteralPath (Join-Path $assets "$state.png") -ErrorAction SilentlyContinue)
        }
        if ($files.Count -eq 0 -and $state -ne 'idle') {
            $files = @(Get-Item -LiteralPath (Join-Path $assets 'idle.png') -ErrorAction SilentlyContinue)
        }
        $frameCache[$state] = @(foreach ($file in $files) {
            try { Read-Frame $file.FullName } catch { }
        })
    }
    $script:frames = $frameCache[$state]
    $script:frameIndex = 0
    $sprite.Source = if ($script:frames.Count) { $script:frames[0] } else { $null }
    $placeholder.Visibility = if ($sprite.Source) { 'Collapsed' } else { 'Visible' }
    if ($script:frames.Count -gt 1 -and $state -notin 'idle', 'unknown' -and [System.Windows.SystemParameters]::ClientAreaAnimation) {
        $frameTimer.Start()
    }
}
$frameTimer.Add_Tick({
    if ($script:frameIndex -eq $script:frames.Count - 1 -and $script:drawnState -notin 'running', 'queued') {
        $frameTimer.Stop()
        return
    }
    $script:frameIndex = ($script:frameIndex + 1) % $script:frames.Count
    $sprite.Source = $script:frames[$script:frameIndex]
})
. (Join-Path $PSScriptRoot 'pet-atlas.ps1')

$brush = { param($hex) [System.Windows.Media.BrushConverter]::new().ConvertFromString($hex) }
function Update-SendState {
    $hasText = -not [string]::IsNullOrWhiteSpace($prompt.Text)
    $send.IsEnabled = (-not $script:busy) -and [bool]$script:view.projectId -and $hasText
}
function Update-Chrome {
    $composerOpen = $composer.Visibility -eq 'Visible'
    $showToolbar = (-not $composerOpen) -and ($win.IsMouseOver -or $compose.IsKeyboardFocused)
    $toolbar.Visibility = if ($composerOpen) { 'Collapsed' } else { 'Visible' }
    $toolbar.Opacity = if ($showToolbar) { 1 } else { 0 }
    $toolbar.IsHitTestVisible = $showToolbar
    $bubble.Visibility = if ($script:view.state -notin 'idle', 'unknown') { 'Visible' } else { 'Hidden' }
}
function Refresh-Pet {
    $status.Text = $script:labels[$script:view.state]
    $title.Text = if ($script:view.title) { $script:view.title } else { $script:labels.current }
    $statusDot.Fill = & $brush $(switch ($script:view.state) {
        'running' { '#3B82F6' }
        'queued' { '#F59E0B' }
        'completed' { '#22C55E' }
        'failed' { '#EF4444' }
        default { '#A0A0AA' }
    })
    $promptHint.Text = $script:labels.hint
    $promptHint.Visibility = if ($prompt.Text.Length) { 'Collapsed' } else { 'Visible' }
    $menuOpen.Header = $script:labels.open
    $menuFollow.Header = $script:labels.follow
    $menuFollow.Visibility = if ($script:view.pinned) { 'Visible' } else { 'Collapsed' }
    $menuHide.Header = $script:labels.hide
    $feedback.Text = ''
    $noticeBar.Visibility = 'Collapsed'
    Update-SendState
    Update-Chrome
    if ($petAtlas) { Update-AtlasPet } else {
        $legacy = switch ($script:view.state) { 'thinking' { 'queued' } 'waiting' { 'queued' } 'streaming' { 'running' } default { $script:view.state } }
        Show-Sprite $legacy
    }
}
function Set-ComposerOpen([bool]$open) {
    $isOpen = $composer.Visibility -eq 'Visible'
    if ($open -eq $isOpen) { return }
    # Keep the character anchored at the same screen X while the bottom bar expands or collapses.
    $oldAnchor = $face.TranslatePoint([System.Windows.Point]::new(0, 0), $win)
    $composer.Visibility = if ($open) { 'Visible' } else { 'Collapsed' }
    if (-not $open) { $script:notice = '' }
    Refresh-Pet
    $win.UpdateLayout()
    $newAnchor = $face.TranslatePoint([System.Windows.Point]::new(0, 0), $win)
    $win.Left += ($oldAnchor.X - $newAnchor.X)
    $handle = [System.Windows.Interop.WindowInteropHelper]::new($win).Handle
    if ($handle -ne [IntPtr]::Zero) {
        $work = [System.Windows.Forms.Screen]::FromHandle($handle).WorkingArea
        $topLeft = $win.PointFromScreen([System.Windows.Point]::new($work.Left, $work.Top))
        $bottomRight = $win.PointFromScreen([System.Windows.Point]::new($work.Right, $work.Bottom))
        $win.Left += [Math]::Max($topLeft.X, [Math]::Min(0, $bottomRight.X - $win.ActualWidth))
        $win.Top += [Math]::Max($topLeft.Y, [Math]::Min(0, $bottomRight.Y - $win.ActualHeight))
    }
    if ($open) {
        $null = $win.Activate()
        $null = $prompt.Focus()
    }
}
function Open-Antigravity([bool]$allowToggle = $false) {
    $outcome = Focus-AntigravityWindow $allowToggle
    if ($outcome -eq 'minimized') {
        $script:focusedLocally = $false
        return
    }
    $script:focusedLocally = ($outcome -eq 'focused')
    if ($script:view.canOpen -and ($script:view.pinned -or -not $script:focusedLocally)) {
        Send-PetAction @{action='open'}
    } elseif (-not $script:focusedLocally) {
        $script:notice = 'openUnavailable'
        Refresh-Pet
    }
}
function Start-Chat {
    if ($script:busy) { return }
    if (-not $script:view.projectId) {
        $script:notice = 'noProject'
        Refresh-Pet
        return
    }
    if ([string]::IsNullOrWhiteSpace($prompt.Text)) {
        $script:notice = 'invalidPrompt'
        Refresh-Pet
        return
    }
    $script:busy = $true
    $prompt.IsReadOnly = $true
    $script:notice = 'sending'
    Refresh-Pet
    Send-PetAction @{action='send'; message=$prompt.Text; projectId=$script:view.projectId}
}
$face.Add_MouseLeftButtonDown({
    param($sender, $eventArgs)
    $script:dragStart = $eventArgs.GetPosition($face)
    $null = $face.CaptureMouse()
})
$face.Add_MouseMove({
    param($sender, $eventArgs)
    if ($null -eq $script:dragStart -or $eventArgs.LeftButton -ne 'Pressed') { return }
    $point = $eventArgs.GetPosition($face)
    if ([Math]::Abs($point.X - $script:dragStart.X) -lt [System.Windows.SystemParameters]::MinimumHorizontalDragDistance -and
        [Math]::Abs($point.Y - $script:dragStart.Y) -lt [System.Windows.SystemParameters]::MinimumVerticalDragDistance) { return }
    $script:dragStart = $null
    $face.ReleaseMouseCapture()
    $script:petDragging = $true
    try { $win.DragMove() } catch { } finally { $script:petDragging = $false }
})
$face.Add_MouseLeftButtonUp({
    if ($null -eq $script:dragStart) { return }
    $script:dragStart = $null
    $overFace = $face.IsMouseOver
    $face.ReleaseMouseCapture()
    if ($overFace) { Open-Antigravity $true }
})
$face.Add_LostMouseCapture({ $script:dragStart = $null })
$face.Add_KeyDown({ param($sender, $e) if ($e.Key -in 'Enter', 'Space') { Open-Antigravity $true; $e.Handled = $true } })
$win.Add_PreviewKeyDown({
    param($sender, $e)
    if ($composer.IsVisible -and $e.Key -eq 'Escape') {
        Set-ComposerOpen $false
        $e.Handled = $true
    }
})
$prompt.Add_PreviewKeyDown({
    param($sender, $e)
    if ($e.Key -eq [System.Windows.Input.Key]::Return) {
        $mods = [System.Windows.Input.Keyboard]::Modifiers
        if ($mods -eq [System.Windows.Input.ModifierKeys]::None -or $mods -eq [System.Windows.Input.ModifierKeys]::Control) {
            Start-Chat
            $e.Handled = $true
        }
    }
})
$win.Add_Deactivated({
    if ($composer.IsVisible -and (-not $script:busy) -and [string]::IsNullOrWhiteSpace($prompt.Text)) {
        Set-ComposerOpen $false
    }
})
$send.Add_Click({ Start-Chat })
$compose.Add_Click({ Set-ComposerOpen $true })
$prompt.Add_TextChanged({
    $promptHint.Visibility = if ($prompt.Text.Length) { 'Collapsed' } else { 'Visible' }
    if ($script:notice -eq 'invalidPrompt' -and -not [string]::IsNullOrWhiteSpace($prompt.Text)) {
        $script:notice = ''
        $feedback.Text = ''
        $noticeBar.Visibility = 'Collapsed'
    }
    Update-SendState
})
$win.Add_MouseEnter({ Update-Chrome })
$win.Add_MouseLeave({ Update-Chrome })
$menuOpen.Add_Click({ Open-Antigravity })
$menuFollow.Add_Click({ Send-PetAction @{action='follow'} })
$menuHide.Add_Click({ $win.Close() })

# StreamReader's asynchronous read keeps the window responsive while stdin is idle.
$script:nextLine = $reader.ReadLineAsync()
$pipeTimer = [System.Windows.Threading.DispatcherTimer]::new()
$pipeTimer.Interval = [TimeSpan]::FromMilliseconds(120)
$pipeTimer.Add_Tick({
    if (-not $script:nextLine.IsCompleted) { return }
    try { $line = $script:nextLine.GetAwaiter().GetResult() } catch { $line = $null }
    if ($null -eq $line) { $script:parentClosed = $true; $win.Close(); return }
    $script:nextLine = $reader.ReadLineAsync()
    $data = ConvertFrom-Json -InputObject $line
    if ($data.state) {
        $script:view = $data
        $script:labels = if ($data.language -and $strings.ContainsKey($data.language)) { $strings[$data.language] } else { $strings.en }
    } elseif ($data.result -in 'opened', 'openUnavailable') {
        $script:notice = if ($data.result -eq 'opened' -or $script:focusedLocally) { '' } else { $data.result }
        $script:focusedLocally = $false
        if ($data.result -eq 'opened') { Set-ComposerOpen $false }
    } elseif ($data.result) {
        $script:busy = $false
        $prompt.IsReadOnly = $false
        $script:notice = ''
        if ($data.result -in 'sent', 'unconfirmed') {
            $prompt.Clear()
            Set-ComposerOpen $false
        }
    }
    Refresh-Pet
})
$win.Add_Closed({
    $atlasTimer.Stop()
    $pipeTimer.Stop()
    $frameTimer.Stop()
    if (-not $script:parentClosed) { Send-PetAction @{action='hide'} }
    [System.Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvokeShutdown('Background')
})
$work = [System.Windows.SystemParameters]::WorkArea
$win.Left = [Math]::Max($work.Left, $work.Right - 360)
$win.Top = [Math]::Max($work.Top, $work.Bottom - 260)
Refresh-Pet
$pipeTimer.Start()
$win.Show()
[System.Windows.Threading.Dispatcher]::Run()
