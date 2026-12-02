record() {
  local id=$1; shift
  local start end rc=0 log="$E/$id.log"
  start=$(date +%s%3N)
  { printf 'cwd=%s\ncommand=' "$(pwd -W)"; printf '%q ' "$@"; printf '\n'; } > "$log"
  "$@" >> "$log" 2>&1 || rc=$?
  end=$(date +%s%3N)
  printf '\nexit=%s duration_ms=%s\n' "$rc" "$((end-start))" >> "$log"
  printf '\n%s: exit=%s duration_ms=%s\n' "$id" "$rc" "$((end-start))"
  return "$rc"
}
