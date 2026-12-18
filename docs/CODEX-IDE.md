# Local Codex IDE

The Codex IDE button opens an independent local `codex app-server` session.
Choose a project in the native authorization dialog. Paste an absolute local directory and confirm Open workspace, or use Browse folders first. The panel explains before
selection that Codex can write inside that workspace and asks for approval
when required. It uses the installed Codex executable and local login.

The panel lists project conversations, resumes a selected conversation and
starts a new thread on request. Send uses its own message box. Ctrl+Enter
sends after composition has settled. An active turn can be interrupted.
Commands, file operations and tool results appear as collapsed activities;
assistant prose and user messages remain visible. Approval requests display
their full details with Allow once and Reject actions bound to the current
request token.

This session does not use the terminal PTY or the existing task planner.
The client uses the shared `jterm_core::codex_ide` protocol implementation.
The visible panel polls immutable snapshots every 100 ms, transferring
content only when the revision changes. A changed workspace lease rejects
old actions and file previews. Closing the panel, reloading the main page or
destroying the application window releases the client and its child process.

Workspace paths from tool events or Markdown can be previewed after an
explicit click. Paths must remain inside the chosen root. The backend pins
a directory file descriptor and walks every component with `openat` and
`O_NOFOLLOW`; symbolic links, parent traversal, special files and `.git`
metadata are rejected. A preview is limited to 8 MiB, or 2 MiB for UTF-8
text. PNG, JPEG, GIF and WebP are displayed as images. Other text is rendered
literally. The panel never executes file contents or loads URLs from output.
Files outside the workspace remain unavailable even when an activity
contains an absolute path.

The CLI conversation reader remains available separately for inline Codex
terminal sessions. It derives activity groups from terminal text and keeps
the original terminal as the input and approval surface. The Codex IDE panel
uses app-server events directly.
