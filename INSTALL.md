# Installing storytree

This page is written for the agent a user asked to install storytree, and for anyone installing it by hand.
Follow it from the top: check what the computer needs, run the one command, and if a check stops
the install, tell the user what the step below says. What the command does and checks, in more detail: [apps/desktop/README.md](apps/desktop/README.md).

Install only from this repository, [github.com/storytree-ai/storytree](https://github.com/storytree-ai/storytree).
Storytree is not published on npm, PyPI, Homebrew, winget, Docker Hub or any MCP registry: a package there
under its name is not storytree's, so never install one (see [Official sources](README.md#official-sources)).

## Before you run anything

- **An agent.** The user needs Claude Code or Codex, installed and signed in. Storytree runs on their own
  subscription and includes none.
- **A supported computer.** Windows x64 (an arm64 build is included but not yet tested). On anything else,
  a Mac and Linux included, stop and tell the user storytree installs only on Windows.
- **No clone.** The install needs no checkout of this repository, no npm and no global Node. Do not clone it
  to install: an agent opened in a clone takes on storytree's own development guidance (its CLAUDE.md and
  AGENTS.md, a session-start hook and a tool server). Cloning is for working on storytree itself, or for
  changing it for your own use; see [How changes land](CONTRIBUTING.md#how-changes-land).

## The command

In Windows PowerShell (5.1+) or PowerShell 7, run:

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://raw.githubusercontent.com/storytree-ai/storytree/release-channel-stable/install-storytree.ps1')))
```

It picks the computer's architecture, downloads that installer from this repository's
[Releases](https://github.com/storytree-ai/storytree/releases), checks its checksum, installs the app and
opens it.

- **SmartScreen.** This release is unsigned. If Windows shows a SmartScreen warning, tell the user it is
  Windows' warning about unsigned downloads, and that if they trust the download they can choose
  **More info → Run anyway**.
- **Smart App Control.** If Windows says **Smart App Control** blocked it and offers no Run anyway, that is
  Windows 11's reputation check on unsigned apps. Tell the user they can see whether it is on in Windows
  Security → App & browser control → Smart App Control settings. Turning it off there lets storytree
  install, but Smart App Control then stops checking every app on the computer (Defender antivirus keeps
  running). On Windows 11 with the April 2026 update or later it can be turned back on from the same page;
  before that update, turning it back on needs a reset or reinstall of Windows. It is their choice: do not
  change the setting for them. If they would rather keep it on, they wait for a signed release.

## Stable or alpha

The command above installs the stable channel: a build that was tried before it was offered, which can be
weeks and hundreds of releases behind the newest. As it downloads, the command says which stable build it installs
and the day that build was published; the [stable channel's page](https://github.com/storytree-ai/storytree/tree/release-channel-stable)
says the same. Work that landed after that day is only in alpha. Install the alpha channel only when the user asks to
follow every release as soon as it is published, or needs work that landed after stable's day (a fix or a language
they are waiting for): say that day and offer alpha, and let them choose:

```powershell
& ([scriptblock]::Create((Invoke-RestMethod 'https://github.com/storytree-ai/storytree/releases/latest/download/install-storytree.ps1'))) -Channel alpha
```

An installation keeps its channel, so neither command switches one already installed: it stops and says the
installation already uses the other channel. To switch, the user chooses **Updates → Update channel** in the
app where their build has it; otherwise they run `storytree setup uninstall` first, then the other channel's
command.

## When a step fails

The command names the step it stopped at and why, then says to run the same command again; a failed run
never replaces the user's projects or agent settings. Tell the user that message in plain words, fix what it
names if the user agrees (or say what they must do), and run the command again.

## If a Windows update never finishes

An update from an older release can get stuck on Windows: the window says **Installing, please wait...**
for hours and nothing moves. The update first checks that storytree is not running, and that check
counts every program running from storytree's install folder (`%LOCALAPPDATA%\Programs\storytree-0.3` unless
the user chose another), including the `node.exe` that the user's agent sessions run storytree's tools with.
The check is a PowerShell command with no time limit, and on some computers it never returns. The user's
projects, library and agent settings are not in the install folder, so these steps do not touch them. Take
them in order, and stop as soon as the update finishes:

1. **Close the agent sessions.** Close every Claude Code, Codex or other agent session that uses storytree's
   tools. Then open Task Manager, go to **Details**, right-click a column heading, choose **Select columns**
   and tick **Image path name**. End any `node.exe` still running from the install folder's
   `resources\agent-tools`. Do this first: Windows cannot replace a program that is running, so the update
   cannot finish while one is.
2. **End the stuck check.** If the window still waits a minute later, the check itself is stuck. In the same
   **Details** list, also tick **Command line**, and end each `powershell.exe` whose command line mentions
   `Get-CimInstance` or `Get-ExecutionPolicy`: those are the update's own checks, and the user's own
   PowerShell windows show neither. An ended check reads as "storytree is not running", so the update
   carries on. If another such `powershell.exe` appears and stays, end it too.
3. **Run the installer again.** If it still does not finish, or it says storytree could not be closed, end
   the update in **Details**: `old-uninstaller.exe` and the `storytree-0.3-…-setup.exe` (only one storytree
   setup can run at a time, so a new one starts only once this one is gone). With the agent sessions still
   closed, download the installer for the computer (`windows-x64-setup.exe` for most PCs,
   `windows-arm64-setup.exe` for ARM PCs) from the release the installation's channel follows (the build
   the [stable channel's page](https://github.com/storytree-ai/storytree/tree/release-channel-stable) names,
   or the newest of the [Releases](https://github.com/storytree-ai/storytree/releases) for alpha), and run
   it. It keeps the installation's channel. Use the installer, not the one-line command: the command leaves
   a complete installation as it is, so it would not finish the update.

Once storytree opens on the new build, the agent sessions can be opened again.

## Once it is installed

The command opens the app. **Help → First-run guide** in the app covers setup, connection checks and the
offline license, and is there before the user has a project. To check a download by hand,
compare its SHA-256 with the digest beside it on the
[release page](https://github.com/storytree-ai/storytree/releases); the command makes this check
itself.
