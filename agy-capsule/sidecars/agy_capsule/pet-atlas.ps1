# Pets v2: 8 columns, 11 rows, transparent 192 x 208 cells.
$petRows = @(
    @(280,110,110,140,140,320), @(120,120,120,120,120,120,120,220),
    @(120,120,120,120,120,120,120,220), @(140,140,140,280), @(180,220,500,260,240),
    @(140,140,140,140,140,140,140,240), @(150,150,150,150,150,260),
    @(120,120,120,120,120,220), @(150,150,150,150,150,280)
)
$petFrames = @{}
$petAtlas = $null
$atlasPath = Join-Path $assets 'gemini-argon-v2.png'
if (Test-Path -LiteralPath $atlasPath) {
    try {
        $sheet = Read-Frame $atlasPath
        if ($sheet.PixelWidth -eq 1536 -and $sheet.PixelHeight -eq 2288) {
            for ($row = 0; $row -lt 11; $row++) {
                $count = if ($row -lt 9) { $petRows[$row].Count } else { 8 }
                for ($col = 0; $col -lt $count; $col++) {
                    $rect = [System.Windows.Int32Rect]::new($col * 192, $row * 208, 192, 208)
                    $crop = [System.Windows.Media.Imaging.CroppedBitmap]::new($sheet, $rect)
                    $crop.Freeze()
                    $petFrames[($row * 8 + $col)] = $crop
                }
            }
            $petAtlas = $sheet
        }
    } catch { $petAtlas = $null }
}

$petClock = [Diagnostics.Stopwatch]::StartNew()
$script:petRow = -1
$script:petNext = 0L
$script:petCol = 0
$script:petState = ''
$script:petDragging = $false
$script:petGreeting = $true
$script:petCelebrating = $false
$atlasTimer = [System.Windows.Threading.DispatcherTimer]::new()
$atlasTimer.Interval = [TimeSpan]::FromMilliseconds(50)

function Update-AtlasPet {
    $state = $script:view.state
    $motion = [System.Windows.SystemParameters]::ClientAreaAnimation
    if ($state -ne $script:petState) {
        $script:petCelebrating = $state -eq 'completed' -and $motion
        $script:petReviewed = $false
        $script:petState = $state
        $script:petRow = -1
    }
    $row = switch ($state) {
        'running' { 7 }
        'streaming' { 7 }
        'thinking' { 8 }
        'waiting' { 6 }
        'queued' { 6 }
        'interrupted' { 6 }
        'completed' { if ($script:petCelebrating) { 4 } elseif ($script:petReviewed) { 0 } else { 8 } }
        'failed' { 5 }
        default { 0 }
    }
    if ($row -ne 0 -or -not $motion) { $script:petGreeting = $false }
    if ($script:petGreeting) {
        $row = 3
    } elseif ($motion -and $row -eq 0 -and $state -in 'idle','completed' -and $face.IsLoaded) {
        $cursor = [System.Windows.Forms.Cursor]::Position
        $p = $face.PointFromScreen([System.Windows.Point]::new($cursor.X, $cursor.Y))
        $dx = $p.X - $face.ActualWidth / 2; $dy = $p.Y - $face.ActualHeight / 2
        if ($script:petDragging -or ($dx*$dx + $dy*$dy -lt 125*125)) {
            # Virtual row: waiting frames 01-04, followed by a held pose.
            $row = 11
        }
    }
    $sourceRow = if ($row -eq 11) { 6 } else { $row }
    $now = $petClock.ElapsedMilliseconds
    if ($row -ne $script:petRow) {
        $script:petRow = $row; $script:petCol = 0
        $script:petNext = $now + $petRows[$sourceRow][0]
    } elseif ($motion -and $now -ge $script:petNext) {
        if ($row -eq 11 -and $script:petCol -eq 3) { return }
        $next = $script:petCol + 1
        if ($next -eq $petRows[$sourceRow].Count) {
            if ($row -eq 3) { $script:petGreeting = $false; return }
            if ($row -eq 4) { $script:petCelebrating = $false; return }
            if ($row -eq 8 -and $state -eq 'completed') { $script:petReviewed = $true; return }
            if ($row -eq 5) { return }
            $next = 0
        }
        $script:petCol = $next
        $script:petNext += $petRows[$sourceRow][$next]
        if ($script:petNext -le $now) { $script:petNext = $now + $petRows[$sourceRow][$next] }
    }
    $sprite.Source = $petFrames[($sourceRow * 8 + $script:petCol)]
}
if ($petAtlas) {
    $face.Width = 144; $face.Height = 156
    [System.Windows.Media.RenderOptions]::SetBitmapScalingMode($sprite, 'HighQuality')
    $placeholder.Visibility = 'Collapsed'
    $atlasTimer.Add_Tick({ Update-AtlasPet })
    $atlasTimer.Start()
}
