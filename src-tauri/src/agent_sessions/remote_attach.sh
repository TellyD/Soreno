#!/bin/sh
# Installed by Soreno: attaches one of its SSH agent sessions from another terminal.
set -u
base="$HOME/.cache/soreno"
sessions="$base/sessions"

fail() {
  printf 'soreno-attach : %s\n' "$1" >&2
  exit 1
}

[ "$#" -le 1 ] || fail "usage : soreno-attach [session]"
[ -t 0 ] && [ -t 1 ] || fail "un terminal est nécessaire (ssh -t)."
own=$(tty) || own=

# Sets `$exe` to the soreno-host of the session's master, else any installed one, as `SESSION_HOST`
# in remote_host.rs.
host_exe() {
  exe= v= k= r=
  read -r v k r exe < "$1/host" 2>/dev/null || exe=
  case $exe in "$HOME"/.cache/soreno/host/*/soreno-host) [ -x "$exe" ] || exe= ;; *) exe= ;; esac
  [ -n "$exe" ] || for exe in "$HOME"/.cache/soreno/host/*/soreno-host; do [ -f "$exe" ] && [ ! -L "$exe" ] && [ -x "$exe" ] && break; exe=; done
  [ -n "$exe" ]
}

# Skips the session this helper runs in: attaching it to itself would loop.
# A soreno-host session leaves `$exe` and its JSON `$status` set; a legacy one empties `$exe`.
live() {
  [ "$1" != "${SORENO_HOST_SESSION:-}" ] || return 1
  if [ -f "$1/host" ]; then
    host_exe "$1" || return 1
    status=$("$exe" status "$1" 2>/dev/null) || return 1
    case $status in *'"state":"live"'*) return 0 ;; *) return 1 ;; esac
  fi
  exe=
  legacy_live "$1"
}

label() {
  name=$(LC_ALL=C tr -d '\000-\037\177' 2>/dev/null < "$1/label") || name=
  [ -n "$name" ] || name=${1##*/}
  if [ -n "$exe" ]; then
    case $status in *'"clients":0'*) attached= ;; *) attached=1 ;; esac
  else
    attached=
    [ ! -x "$1/socket" ] || attached=1
  fi
  if [ -n "$attached" ]; then
    printf '%s · rattachée' "$name"
  else
    printf '%s' "$name"
  fi
}

attach() {
  live "$1" || fail "session introuvable ou arrêtée."
  printf 'Ctrl+\\ pour se détacher sans arrêter la session.\n'
  # The host gives the size back to the other clients itself.
  [ -z "$exe" ] || exec "$exe" attach --tty "$1"
  legacy_attach "$1"
}

# shortcut: dtach sessions started by Soreno 1.6 or older stay listed and attachable; delete the
# `legacy_` functions and their callers in 1.9, with remote_legacy.rs.
legacy_live() {
  [ -S "$1/socket" ] || return 1
  pid=
  read -r pid _ 2>/dev/null < "$1/pid" || return 1
  case $pid in '' | *[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null || return 1
  [ "$(cat "$1/tty" 2>/dev/null)" != "$own" ]
}

# The last attached client sets the PTY size: give the previous size back on exit so the
# Soreno window does not keep this terminal's layout, unless someone resized it since.
legacy_restore() {
  case $saved in [0-9]*' '[0-9]*) ;; *) return 0 ;; esac
  current=$(stty size 2>/dev/null < "$tty") || return 0
  [ "$current" != "$saved" ] || return 0
  # After a hangup this terminal is gone: its size at attach time stands in.
  mine=$(stty size 2>/dev/null) || mine=$applied
  [ "$current" = "$mine" ] || return 0
  set -- $saved
  stty rows "$1" cols "$2" 2>/dev/null < "$tty" || :
}

legacy_attach() {
  dtach=
  for candidate in "$base"/dtach/*/dtach; do
    if [ -f "$candidate" ] && [ -x "$candidate" ]; then
      dtach=$candidate
      break
    fi
  done
  [ -n "$dtach" ] || fail "dtach introuvable dans $base/dtach."
  tty=$(cat "$1/tty" 2>/dev/null) || tty=
  saved=
  applied=$(stty size 2>/dev/null) || applied=
  case $tty in /dev/*) saved=$(stty size 2>/dev/null < "$tty") || saved= ;; esac
  trap 'legacy_restore; exit 129' HUP
  trap 'legacy_restore; exit 143' TERM
  "$dtach" -a "$1/socket" -z -r winch
  code=$?
  legacy_restore
  exit "$code"
}

if [ "$#" -eq 1 ]; then
  case $1 in ???????????????????????????????? ) ;; *) fail "session invalide." ;; esac
  case $1 in *[!0-9a-f]*) fail "session invalide." ;; esac
  attach "$sessions/$1"
fi

count=0
for dir in "$sessions"/*; do
  [ -d "$dir" ] && live "$dir" || continue
  count=$((count + 1))
  eval "session_$count=\$dir"
  printf '%2d  %s\n' "$count" "$(label "$dir")"
done
[ "$count" -gt 0 ] || fail "aucune session Soreno active sur ce serveur."
# Some mobile clients send CR LF: an empty line re-prompts instead of quitting.
while :; do
  printf 'Session à rattacher (1-%d, q pour quitter) : ' "$count"
  read -r choice || exit 0
  [ "$choice" != q ] || exit 0
  case $choice in '' | *[!0-9]*) continue ;; esac
  # `01` would otherwise look up an undefined `session_01`.
  choice=${choice#"${choice%%[!0]*}"}
  [ -n "$choice" ] && [ "$choice" -le "$count" ] || continue
  eval "attach \"\$session_$choice\""
done
