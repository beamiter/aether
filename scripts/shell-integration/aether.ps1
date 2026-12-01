# Dot-source explicitly in an interactive PowerShell profile.
if ($script:__aetherIntegrationLoaded) { return }
$script:__aetherIntegrationLoaded = $true
$script:__aetherOriginalPrompt = ${function:prompt}
function global:prompt {
    $lastStatus = if ($?) { 0 } else { 1 }
    $esc = [char]27
    $bel = [char]7
    $uri = if ($PWD.Provider.Name -eq 'FileSystem') { ([Uri]$PWD.ProviderPath).AbsoluteUri } else { $null }
    [Console]::Write("${esc}]133;D;$lastStatus${bel}")
    if ($uri) { [Console]::Write("${esc}]7;$uri${bel}") }
    [Console]::Write("${esc}]133;A${bel}")
    $text = if ($script:__aetherOriginalPrompt) { & $script:__aetherOriginalPrompt } else { "PS $PWD> " }
    return "$text${esc}]133;B${bel}"
}
if (Get-Command Set-PSReadLineOption -ErrorAction SilentlyContinue) {
    $script:__aetherEnterHandler = (Get-PSReadLineOption).CommandValidationHandler
    Set-PSReadLineOption -CommandValidationHandler {
        param($commandAst)
        if ($script:__aetherEnterHandler) { & $script:__aetherEnterHandler $commandAst }
        [Console]::Write("$([char]27)]133;C$([char]7)")
    }
}
