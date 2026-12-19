# Soreno [![Latest release](https://img.shields.io/github/v/release/TellyD/Soreno)](https://github.com/TellyD/Soreno/releases/latest)

**All your coding agents in one window.**

Run Claude Code, Codex, Pi and OMP side by side. See who needs a reply
and review code changes across projects. Open source for Windows, macOS
and Linux.

[Download](https://github.com/TellyD/Soreno/releases/latest) ·
[Website](https://www.soreno.dev) ·
[Changelog](https://www.soreno.dev/en/changelog)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/agents-dark.webp">
  <img alt="The Inbox alongside a Claude Code session and its Git diff" src="docs/screenshots/agents-light.webp">
</picture>

## Get started

[Download the latest release](https://github.com/TellyD/Soreno/releases/latest).
No build required.

- **Windows x64**: `-setup.exe` (unsigned; Windows may show an unknown publisher).
- **macOS**: signed and notarized `.dmg` for Apple Silicon (`aarch64`) or Intel (`x64`).
- **Linux x86_64**: `.deb`, `.rpm` or AppImage. See [Linux setup](CONTRIBUTING.md#linux-setup).

Add a folder locally, in WSL on Windows or over SSH. Choose **New session**
to run an agent CLI installed there or open a regular terminal.

## Agent sessions and Git

- **Inbox**: track sessions across projects and get notified when an agent needs you.
- **Worktrees**: isolate each agent's changes or group repositories for one agent.
- **Git**: comment on diffs, commit changes and review GitHub pull requests or GitLab merge requests.
- **SSH**: close Soreno without stopping agents on Linux or macOS servers. Schedule
  recurring runs on Linux with systemd user timers and lingering enabled.

## Kanban

Start an agent from a local issue or a Linear ticket. Open the issue beside
the session and send comments directly to the agent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/kanban-dark.webp">
  <img alt="Kanban issues grouped by status, with active agents on their cards" src="docs/screenshots/kanban-light.webp">
</picture>

## Design

Ask Claude Code, Codex or OMP for mockups. Compare them side by side,
edit text and styles directly, then send selected frames to a coding
agent for implementation.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/design-blocks-dark.webp">
  <img alt="Three mockups and the style inspector for a selected button" src="docs/screenshots/design-blocks-light.webp">
</picture>

## Chat (OMP)

Use OMP without a terminal. Expand commands and diffs, answer questions
and follow the task list as the agent works.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/chat-dark.webp">
  <img alt="OMP chat with an expanded code diff and the current task" src="docs/screenshots/chat-light.webp">
</picture>

## Notes and local data

Write Markdown notes in local vaults and switch between source and live
preview. Find your files under **Settings → General → Diagnostics →
Open data folder**.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, native builds
and tests.

## License

Soreno's code is released under the [MIT](LICENSE) license. Third-party
components keep their own: ConPTY (MIT, `src-tauri/conpty/`) and those listed in
[`public/third-party-notices.txt`](public/third-party-notices.txt).
