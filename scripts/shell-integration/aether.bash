# Source explicitly from interactive Bash. No file is installed or changed.
[[ $- == *i* ]] || return 0
[[ ${__aether_integration_loaded-} ]] && return 0
__aether_integration_loaded=1
__aether_cwd_uri() {
  local LC_ALL=C value=$PWD result= byte code i
  for ((i=0;i<${#value};i++)); do
    byte=${value:i:1}
    case $byte in [/a-zA-Z0-9._~-]) result+=$byte;; *) printf -v code '%02X' "'$byte"; result+=%$code;; esac
  done
  printf '\033]7;file://localhost%s\007' "$result"
}
__aether_prompt() {
  local result=$?
  printf '\033]133;D;%d\007' "$result"
  __aether_cwd_uri
  printf '\033]133;A\007'
  return "$result"
}
if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a '* ]]; then
  PROMPT_COMMAND=(__aether_prompt "${PROMPT_COMMAND[@]}")
else
  PROMPT_COMMAND="__aether_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
fi
PS0=$'\033]133;C\007'${PS0-}
PS1=${PS1-}'\[\e]133;B\a\]'
