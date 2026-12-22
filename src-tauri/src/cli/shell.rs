#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Shell {
    Bash,
    Zsh,
    Fish,
    Pwsh,
}
impl Shell {
    pub(super) fn parse(name: &str) -> Result<Self, String> {
        match name {
            "bash" => Ok(Self::Bash),
            "zsh" => Ok(Self::Zsh),
            "fish" => Ok(Self::Fish),
            "pwsh" | "powershell" => Ok(Self::Pwsh),
            _ => Err("Choose bash, zsh, fish, or pwsh.".into()),
        }
    }
    pub(super) fn integration(self) -> &'static str {
        match self {
            Self::Bash => include_str!("../../../scripts/shell-integration/aether.bash"),
            Self::Zsh => include_str!("../../../scripts/shell-integration/aether.zsh"),
            Self::Fish => include_str!("../../../scripts/shell-integration/aether.fish"),
            Self::Pwsh => include_str!("../../../scripts/shell-integration/aether.ps1"),
        }
    }
    pub(super) fn completion(self) -> String {
        let flags="--help --version --doctor --json --check-config --config-path --print-config-path --init-config --print-default-config --restore-config-backup --shell-integration --generate-completion --completion --safe-mode --no-restore --ide --terminal --mode --working-directory --execute --title --fullscreen --maximized --config";
        match self{
 Self::Bash=>format!("# Aether Bash completion\n_aether() {{ local cur=${{COMP_WORDS[COMP_CWORD]}} prev=${{COMP_WORDS[COMP_CWORD-1]}}; case $prev in --mode) COMPREPLY=($(compgen -W 'shell block unified chat' -- \"$cur\"));; --shell-integration|--generate-completion|--completion) COMPREPLY=($(compgen -W 'bash zsh fish pwsh' -- \"$cur\"));; *) COMPREPLY=($(compgen -W '{flags}' -- \"$cur\"));; esac; }}\ncomplete -o default -o bashdefault -F _aether aether\n"),
 Self::Zsh=>format!("#compdef aether\n_aether() {{ _arguments '--ide[Vim9 project or file]:path:_files' '--terminal[Plain shell with terminal Vim]:directory:_directories' '--mode[Initial mode]:mode:(shell block unified chat)' '--working-directory[Startup directory]:directory:_directories' '--config[Keybindings file]:file:_files' '*:argument:({flags})'; }}\ncompdef _aether aether\n"),
 Self::Fish=>flags.split_whitespace().map(|flag|format!("complete -c aether -l {}\n",&flag[2..])).collect(),
 Self::Pwsh=>format!("Register-ArgumentCompleter -Native -CommandName aether -ScriptBlock {{ param($wordToComplete,$commandAst,$cursorPosition) @({}) | Where-Object {{ $_ -like \"$wordToComplete*\" }} | ForEach-Object {{ [System.Management.Automation.CompletionResult]::new($_,$_, 'ParameterName',$_) }} }}\n",flags.split_whitespace().map(|flag|format!("'{flag}'")).collect::<Vec<_>>().join(",")),
 }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shell_outputs_cover_supported_shells_and_flags() {
        for shell in [Shell::Bash, Shell::Zsh, Shell::Fish, Shell::Pwsh] {
            assert!(shell.integration().contains("133;"));
            let completion = shell.completion();
            assert!(completion.contains("safe-mode"));
            assert!(completion.contains("terminal"));
            assert!(completion.contains("restore-config-backup"));
        }
        assert_eq!(Shell::parse("powershell").unwrap(), Shell::Pwsh);
        assert!(Shell::parse("invalid").is_err());
    }
}

#[cfg(test)]
mod bash_tests {
    use super::*;
    use std::process::Command;
    #[test]
    fn emitted_bash_hooks_preserve_exit_status_existing_hooks_and_escape_cwd() {
        let directory = tempfile::tempdir().unwrap();
        let cwd = directory.path().join("space 中文\n\u{1b}tail");
        std::fs::create_dir(&cwd).unwrap();
        let script = directory.path().join("integration.bash");
        std::fs::write(&script, Shell::Bash.integration()).unwrap();
        let output=Command::new("/bin/bash").args(["--noprofile","--norc","-ic","PROMPT_COMMAND=(existing_hook); source \"$1\"; before=$PS1; source \"$1\"; [[ $before == \"$PS1\" ]] || exit 9; [[ ${PROMPT_COMMAND[1]} == existing_hook ]] || exit 8; false; __aether_prompt; printf 'STATUS:%s' \"$?\";", "aether-integration-test"])
          .arg(script).current_dir(cwd).env_remove("ENV").env_remove("BASH_ENV").output().unwrap();
        assert!(output.status.success());
        let text = String::from_utf8_lossy(&output.stdout);
        assert!(text.contains("\u{1b}]133;D;1\u{7}"));
        assert!(text.contains("STATUS:1"));
        assert!(text.contains("%20"));
        assert!(text.contains("%0A%1Btail"));
    }
}
