# Shared release manifest for the user installer and Debian bundle. Only ship
# the reviewed examples, independent of other files in a developer's checkout.
read_workflow_assets() {
    local directory="$1" name path
    workflow_sources=()
    if [[ ! -d "$directory" || -L "$directory" ]]; then
        printf 'Expected a workflow source directory at %s\n' "$directory" >&2
        return 1
    fi
    for name in docker-tail-logs find-large-files git-feature git-rebase-interactive kill-port ssh-tunnel; do
        path="$directory/$name.yaml"
        if [[ ! -f "$path" || ! -r "$path" || ! -s "$path" || -L "$path" ]]; then
            printf 'Expected a readable workflow example at %s\n' "$path" >&2
            return 1
        fi
        workflow_sources+=("$path")
    done
}
