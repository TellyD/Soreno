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
# Leaves `$exe` and the session's JSON `$status` set.
live() {
  [ "$1" != "${SORENO_HOST_SESSION:-}" ] && [ -f "$1/host" ] || return 1
  host_exe "$1" || return 1
  status=$("$exe" status "$1" 2>/dev/null) || return 1
  case $status in *'"state":"live"'*) return 0 ;; *) return 1 ;; esac
}

label() {
  name=$(LC_ALL=C tr -d '\000-\037\177' 2>/dev/null < "$1/label") || name=
  [ -n "$name" ] || name=${1##*/}
  case $status in
    *'"clients":0'*) printf '%s' "$name" ;;
    *) printf '%s · rattachée' "$name" ;;
  esac
}

attach() {
  live "$1" || fail "session introuvable ou arrêtée."
  printf 'Ctrl+\\ pour se détacher sans arrêter la session.\n'
  # The host gives the size back to the other clients itself.
  exec "$exe" attach --tty "$1"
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
