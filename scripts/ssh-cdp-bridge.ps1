param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Target,

    [string]$PortFile = (Join-Path $env:APPDATA 'Antigravity\DevToolsActivePort'),

    [string]$RemotePortFile = '',

    [ValidateRange(1, 3600)]
    [int]$Interval = 2,

    [string[]]$SshArgs = @(),

    [switch]$Once
)

$ErrorActionPreference = 'Stop'

function Write-Bilingual {
    param([string]$En, [string]$Zh, [switch]$IsError)
    $msg = "[English]`n$En`n[中文]`n$Zh"
    if ($IsError) { [Console]::Error.WriteLine($msg) } else { Write-Output $msg }
}

function Read-ValidPort {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    try {
        $firstLine = (Get-Content -LiteralPath $Path -TotalCount 1 -ErrorAction Stop)
        if ($null -eq $firstLine) { return $null }
        $trimmed = $firstLine.Trim()
        if ($trimmed -notmatch '^\d{1,5}$') { return $null }
        $num = [int]$trimmed
        if ($num -lt 1 -or $num -gt 65535) { return $null }
        return $trimmed
    } catch {
        return $null
    }
}

function ConvertTo-ShSingleQuoted {
    param([string]$Value)
    return "'" + ($Value -replace "'", "'\''") + "'"
}

function Build-RemoteCommand {
    param([string]$Port)
    $rfileExpr = if ([string]::IsNullOrWhiteSpace($RemotePortFile)) {
        '"${XDG_CONFIG_HOME:-$HOME/.config}/Antigravity/DevToolsActivePort.d/$p.$$"'
    } else {
        ConvertTo-ShSingleQuoted $RemotePortFile
    }
    return "set -eu; p=$Port; f=$rfileExpr; mkdir -p -- `"`$(dirname -- `"`$f`")`"; tmp=`"`${f}.agy-bridge.`$`$.tmp`"; printf '%s\n' `"`$p`" > `"`$tmp`" && mv -f -- `"`$tmp`" `"`$f`"; cleanup() { if [ -f `"`$f`" ] && [ `"`$(head -n 1 -- `"`$f`" 2>/dev/null | tr -d '\r\n \t')`" = `"`$p`" ]; then rm -f -- `"`$f`"; fi; }; trap cleanup EXIT HUP INT TERM; cat >/dev/null"
}

$sshExe = if ($env:AGY_SSH_BIN) { $env:AGY_SSH_BIN } else { 'ssh' }
$proc = $null
$activePort = $null

function Stop-Tunnel {
    if ($null -ne $script:proc) {
        try {
            if (-not $script:proc.HasExited) {
                try { $script:proc.StandardInput.Close() } catch {}
                if (-not $script:proc.WaitForExit(1500)) {
                    $script:proc.Kill()
                }
            }
        } catch {}
        try { $script:proc.Dispose() } catch {}
        $script:proc = $null
    }
    $script:activePort = $null
}

function Start-Tunnel {
    param([string]$Port)
    $remoteCmd = Build-RemoteCommand -Port $Port
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $sshExe
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true

    $argsList = New-Object System.Collections.Generic.List[string]
    $argsList.Add('-T')
    $argsList.Add('-o'); $argsList.Add('RemoteCommand=none')
    $argsList.Add('-o'); $argsList.Add('ExitOnForwardFailure=yes')
    $argsList.Add('-o'); $argsList.Add('ServerAliveInterval=30')
    $argsList.Add('-o'); $argsList.Add('ServerAliveCountMax=3')
    $argsList.Add('-R'); $argsList.Add("127.0.0.1:${Port}:127.0.0.1:${Port}")
    foreach ($a in $SshArgs) { $argsList.Add($a) }
    $argsList.Add($Target)
    $argsList.Add($remoteCmd)

    if ($psi.PSObject.Properties['ArgumentList']) {
        foreach ($a in $argsList) { $psi.ArgumentList.Add($a) }
    } else {
        $escaped = $argsList | ForEach-Object {
            if ($_ -match '[\s"]') { '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' } else { $_ }
        }
        $psi.Arguments = $escaped -join ' '
    }

    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()
    $script:proc = $p
    $script:activePort = $Port
    Write-Bilingual `
        -En "Bridging local CDP port $Port to $Target..." `
        -Zh "正在将本地 CDP 端口 $Port 反向转发到 $Target..."
}

$waitingLogged = $false
try {
    while ($true) {
        $nextPort = Read-ValidPort -Path $PortFile
        if ($null -ne $nextPort) {
            $waitingLogged = $false
            if ($null -ne $proc -and $proc.HasExited) {
                Stop-Tunnel
                if ($Once) { exit 0 }
                Write-Bilingual -IsError `
                    -En 'SSH tunnel exited; reconnecting...' `
                    -Zh 'SSH 隧道已断开，正在重连...'
            }
            if ($nextPort -ne $activePort) {
                if ($null -ne $proc) {
                    Write-Bilingual `
                        -En "Local CDP port changed ($activePort -> $nextPort); restarting tunnel..." `
                        -Zh "检测到本地 CDP 端口变更（$activePort 变为 $nextPort），正在重建隧道..."
                    Stop-Tunnel
                    if ($Once) { exit 0 }
                }
                Start-Tunnel -Port $nextPort
                if ($Once) {
                    $proc.WaitForExit()
                    exit $proc.ExitCode
                }
            }
        } else {
            if ($null -ne $proc) {
                Stop-Tunnel
                if ($Once) { exit 0 }
            }
            if (-not $waitingLogged) {
                Write-Bilingual -IsError `
                    -En "Waiting for valid DevToolsActivePort at: $PortFile (make sure Antigravity started with --remote-debugging-port=0)" `
                    -Zh "正在等待有效的 DevToolsActivePort：$PortFile（请确认 Antigravity 已带 --remote-debugging-port=0 启动）"
                $waitingLogged = $true
            }
            if ($Once) { exit 1 }
        }
        Start-Sleep -Seconds $Interval
    }
} finally {
    Stop-Tunnel
}
