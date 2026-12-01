# Source explicitly from interactive Zsh. Existing hooks are retained.
[[ -o interactive ]] || return 0
[[ -n ${__aether_integration_loaded-} ]] && return 0
typeset -g __aether_integration_loaded=1
autoload -Uz add-zsh-hook
__aether_cwd_uri() {
  emulate -L zsh
  local LC_ALL=C value=$PWD result= byte code
  local -i i
  for ((i=1;i<=${#value};i++)); do
    byte=$value[i]
    case $byte in [/a-zA-Z0-9._~-]) result+=$byte;; *) printf -v code '%02X' "'$byte"; result+=%$code;; esac
  done
  printf '\033]7;file://localhost%s\007' "$result"
}
__aether_precmd() {
  local result=$?
  printf '\033]133;D;%d\007' "$result"
  __aether_cwd_uri
  printf '\033]133;A\007'
  return $result
}
__aether_preexec() { printf '\033]133;C\007'; }
add-zsh-hook precmd __aether_precmd
add-zsh-hook preexec __aether_preexec
PS1=${PS1-}$'%{\e]133;B\a%}'
