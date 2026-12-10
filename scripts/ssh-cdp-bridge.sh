#!/usr/bin/env sh
set -eu

# Messages print as an [English] block, then a [中文] block.
say() { printf '[English]\n%s\n[中文]\n%s\n' "$1" "$2"; }

usage() {
    cat <<'EOF'
Usage / 用法:
  sh scripts/ssh-cdp-bridge.sh [options] <ssh-target> [-- extra ssh args...]

Bridge local Antigravity Desktop's DevTools debugging port to a remote Linux
host over SSH so agy-capsule running on the remote host can inject the footer
capsule into the remote SSH window.

将本地 Antigravity Desktop 的调试端口通过 SSH 反向转发到远程 Linux 服务器，
使远程运行的 agy-capsule 能向该 SSH 远程窗口注入底栏胶囊。

Options / 选项:
  --port-file <path>         Local DevToolsActivePort path (auto-detected by default)
                             本地 DevToolsActivePort 路径（默认自动检测）
  --remote-port-file <path>  Override remote record path (default: a unique record in DevToolsActivePort.d)
                             自定义远程记录路径（默认：DevToolsActivePort.d 中的独立记录）
  --interval <seconds>       Poll interval in seconds (default: 2)
                             端口变更检查间隔，单位秒（默认：2）
  --once                     Run a single bridge session and exit when it ends
                             仅建立一次转发，断开后退出
  -h, --help                 Show this help message / 显示帮助信息
EOF
}

default_port_file() {
    if [ -n "${AGY_CDP_PORT_FILE:-}" ]; then
        printf '%s\n' "$AGY_CDP_PORT_FILE"
        return
    fi
    case "$(uname -s 2>/dev/null || printf unknown)" in
        Darwin)
            printf '%s/Library/Application Support/Antigravity/DevToolsActivePort\n' "$HOME"
            ;;
        *)
            printf '%s/Antigravity/DevToolsActivePort\n' "${XDG_CONFIG_HOME:-$HOME/.config}"
            ;;
    esac
}

read_valid_port() {
    file="$1"
    [ -f "$file" ] || return 1
    port="$(head -n 1 -- "$file" 2>/dev/null | tr -d '\r\n \t')"
    case "$port" in
        ''|*[!0-9]*) return 1 ;;
    esac
    if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
        return 1
    fi
    printf '%s\n' "$port"
}

PORT_FILE=""
REMOTE_PORT_FILE=""
INTERVAL=2
ONCE=0
SSH_TARGET=""
SSH_BIN="${AGY_SSH_BIN:-ssh}"

# Collect extra ssh arguments via positional parameters after parsing.
EXTRA_COUNT=0
while [ "$#" -gt 0 ]; do
    case "$1" in
        -h|--help)
            usage
            exit 0
            ;;
        --port-file)
            [ "$#" -ge 2 ] || { say 'Missing value for --port-file' '--port-file 缺少参数值' >&2; exit 2; }
            PORT_FILE="$2"
            shift 2
            ;;
        --remote-port-file)
            [ "$#" -ge 2 ] || { say 'Missing value for --remote-port-file' '--remote-port-file 缺少参数值' >&2; exit 2; }
            REMOTE_PORT_FILE="$2"
            shift 2
            ;;
        --interval)
            [ "$#" -ge 2 ] || { say 'Missing value for --interval' '--interval 缺少参数值' >&2; exit 2; }
            INTERVAL="$2"
            shift 2
            ;;
        --once)
            ONCE=1
            shift
            ;;
        --)
            shift
            break
            ;;
        -*)
            say "Unknown option: $1 (pass ssh options after --)" "未知选项：$1（ssh 额外参数请放在 -- 之后）" >&2
            exit 2
            ;;
        *)
            if [ -z "$SSH_TARGET" ]; then
                SSH_TARGET="$1"
                shift
            else
                break
            fi
            ;;
    esac
done

case "$INTERVAL" in
    ''|*[!0-9]*) say "Invalid --interval: $INTERVAL" "无效的 --interval：$INTERVAL" >&2; exit 2 ;;
esac
if [ "$INTERVAL" -lt 1 ]; then
    say "Invalid --interval: $INTERVAL" "无效的 --interval：$INTERVAL" >&2
    exit 2
fi

if [ -z "$SSH_TARGET" ]; then
    usage >&2
    exit 2
fi

if [ -z "$PORT_FILE" ]; then
    PORT_FILE="$(default_port_file)"
fi

if [ -z "$REMOTE_PORT_FILE" ]; then
    REMOTE_PATH_LITERAL=0
else
    REMOTE_PATH_LITERAL=1
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/agy-ssh-bridge.XXXXXX")"
FIFO="$TMP_DIR/keepalive.fifo"
mkfifo "$FIFO"
SSH_PID=""
ACTIVE_PORT=""

stop_tunnel() {
    if [ -n "$SSH_PID" ]; then
        kill "$SSH_PID" 2>/dev/null || true
        wait "$SSH_PID" 2>/dev/null || true
        SSH_PID=""
    fi
    exec 3>&- 2>/dev/null || true
    ACTIVE_PORT=""
}

cleanup_local() {
    stop_tunnel
    rm -rf -- "$TMP_DIR"
}

trap cleanup_local EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Quote a string for safe inclusion inside remote POSIX sh single quotes.
sh_quote() {
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

build_remote_cmd() {
    port="$1"
    if [ "$REMOTE_PATH_LITERAL" -eq 1 ]; then
        rfile_expr="$(sh_quote "$REMOTE_PORT_FILE")"
    else
        rfile_expr='"${XDG_CONFIG_HOME:-$HOME/.config}/Antigravity/DevToolsActivePort.d/$p.$$"'
    fi
    printf '%s' "set -eu; p=${port}; f=${rfile_expr}; mkdir -p -- \"\$(dirname -- \"\$f\")\"; tmp=\"\${f}.agy-bridge.\$\$.tmp\"; printf '%s\\n' \"\$p\" > \"\$tmp\" && mv -f -- \"\$tmp\" \"\$f\"; cleanup() { if [ -f \"\$f\" ] && [ \"\$(head -n 1 -- \"\$f\" 2>/dev/null | tr -d '\\r\\n \\t')\" = \"\$p\" ]; then rm -f -- \"\$f\"; fi; }; trap cleanup EXIT HUP INT TERM; cat >/dev/null"
}

start_tunnel() {
    port="$1"
    shift
    remote_cmd="$(build_remote_cmd "$port")"
    exec 3<>"$FIFO"
    "$SSH_BIN" -T \
        -o RemoteCommand=none \
        -o ExitOnForwardFailure=yes \
        -o ServerAliveInterval=30 \
        -o ServerAliveCountMax=3 \
        -R "127.0.0.1:${port}:127.0.0.1:${port}" \
        "$@" \
        "$SSH_TARGET" \
        "$remote_cmd" <&3 &
    SSH_PID="$!"
    ACTIVE_PORT="$port"
    say "Bridging local CDP port ${port} to ${SSH_TARGET}..." \
        "正在将本地 CDP 端口 ${port} 反向转发到 ${SSH_TARGET}..."
}

WAITING_LOGGED=0
while :; do
    if NEXT_PORT="$(read_valid_port "$PORT_FILE")"; then
        WAITING_LOGGED=0
        if [ -n "$SSH_PID" ] && ! kill -0 "$SSH_PID" 2>/dev/null; then
            wait "$SSH_PID" 2>/dev/null || true
            SSH_PID=""
            ACTIVE_PORT=""
            exec 3>&- 2>/dev/null || true
            if [ "$ONCE" -eq 1 ]; then
                exit 0
            fi
            say "SSH tunnel exited; reconnecting..." "SSH 隧道已断开，正在重连..." >&2
        fi
        if [ "$NEXT_PORT" != "$ACTIVE_PORT" ]; then
            if [ -n "$SSH_PID" ]; then
                say "Local CDP port changed (${ACTIVE_PORT} -> ${NEXT_PORT}); restarting tunnel..." \
                    "检测到本地 CDP 端口变更（${ACTIVE_PORT} 变为 ${NEXT_PORT}），正在重建隧道..."
                stop_tunnel
                if [ "$ONCE" -eq 1 ]; then
                    exit 0
                fi
            fi
            start_tunnel "$NEXT_PORT" "$@"
            if [ "$ONCE" -eq 1 ]; then
                wait "$SSH_PID"
                exit $?
            fi
        fi
    else
        if [ -n "$SSH_PID" ]; then
            stop_tunnel
            if [ "$ONCE" -eq 1 ]; then
                exit 0
            fi
        fi
        if [ "$WAITING_LOGGED" -eq 0 ]; then
            say "Waiting for valid DevToolsActivePort at: ${PORT_FILE} (make sure Antigravity started with --remote-debugging-port=0)" \
                "正在等待有效的 DevToolsActivePort：${PORT_FILE}（请确认 Antigravity 已带 --remote-debugging-port=0 启动）" >&2
            WAITING_LOGGED=1
        fi
        if [ "$ONCE" -eq 1 ]; then
            exit 1
        fi
    fi
    sleep "$INTERVAL"
done
