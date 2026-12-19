# Local Codex IDE

The Codex IDE button opens an independent local `codex app-server` session.
Authorize only a trusted local project. Paste its absolute directory in the
native authorization dialog and confirm **Open workspace**, or use **Browse
folders** first. The panel explains before
selection that Codex can write inside that workspace and asks for approval
when required. It uses the installed Codex executable and local login.

The panel lists project conversations, resumes a selected conversation and
starts a new thread on request. Send uses its own message box. Ctrl+Enter
sends after composition has settled. An active turn can be interrupted.
Commands, file operations and tool results appear as collapsed activities.
Assistant prose and user messages remain visible. Approval requests display
their full details with Allow once and Reject actions bound to the current
request token.

Use the arrows beside **Questions** to move between your messages in the
loaded history. With the conversation focused, Alt+↑ and Alt+↓ do the
same. Scroll up or choose a question to pause automatic scrolling. Aether
keeps your place as earlier turns load and shows **New ↓** when a reply
arrives or grows. Choose **Latest ↓** or **New ↓** (Alt+End) to follow
replies again. These navigation actions leave search mode and keep the
draft intact.

**Find in conversation** searches loaded messages, code and tool output.
Press Ctrl+F in the panel, type literal text and use Enter or Shift+Enter to
move forward or back. F3 and Shift+F3 also work. Search ignores case and
wraps around. The counter updates as replies arrive. Press Esc or **Clear**
to return to your reading position. Use **Load earlier turns** to search
more of the conversation. **Filter conversations** narrows the title list.

Each conversation keeps its own unsent text and images in memory. **New
conversation** has a separate draft until its first send. **Hide** keeps
these drafts. **Close session** asks before discarding them. Reloading the
page or quitting Aether clears them. Send or clear the active draft before
archiving its conversation. If a turn fails to start or is interrupted before
Codex accepts the message, the text and images return to the composer.

To send an image, choose **Attach image…**, enter its project path, and
choose **Preview**. You can also open an image link from a message.
Review the image, click **Add image to draft**, then enter a message and
press **Send**. Attach up to eight distinct images. Click an attachment to
remove it. Attachments require a matching PNG, JPEG, WebP or GIF extension
and an absolute path of at most 2,048 UTF-8 bytes. Other previews remain
view-only. Aether checks the workspace directory and each previewed file's
digest again before sending. Codex app-server then reads the local paths
directly, so keep the files unchanged until the request completes.

This session does not use the terminal PTY or the existing task planner.
The client uses the shared `jterm_core::codex_ide` protocol implementation.
The visible panel polls immutable snapshots every 100 ms, transferring
content only when the revision changes. A changed workspace lease rejects
old actions and file previews. When polling reports that the workspace has
changed, the panel stops polling. Copy any text from the read-only draft
before closing the session. Closing the session, reloading the main page or
destroying the application window releases the client and its child process.

Workspace paths from tool events or Markdown can be previewed after an
explicit click. Paths must remain inside the chosen root. The backend pins
a directory file descriptor and walks every component with `openat` and
`O_NOFOLLOW`. Symbolic links, parent traversal, special files and `.git`
metadata are rejected. A preview is limited to 8 MiB, or 2 MiB for UTF-8
text. PNG, JPEG, GIF and WebP are displayed as images. Other text is rendered
literally. The panel never executes file contents or loads URLs from output.
Files outside the workspace remain unavailable even when an activity
contains an absolute path.

The CLI conversation reader remains available separately for inline Codex
terminal sessions. It derives activity groups from terminal text and keeps
the original terminal as the input and approval surface. The Codex IDE panel
uses app-server events directly.
