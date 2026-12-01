# Source explicitly from interactive Fish. Existing prompt functions remain.
status is-interactive; or return
set -q __aether_integration_loaded; and return
set -g __aether_integration_loaded 1
function __aether_prompt --on-event fish_prompt
    set -l result $status
    printf '\033]133;D;%d\007' $result
    set -l encoded (string escape --style=url -- "$PWD")
    set encoded (string replace -ai '%2F' '/' -- "$encoded")
    printf '\033]7;file://localhost%s\007\033]133;A\007' "$encoded"
end
function __aether_preexec --on-event fish_preexec
    printf '\033]133;C\007'
end
