# Loom

[中文](README.zh.md) · [English](README.md)

> A local AI workbench for thinking: start a conversation, branch the questions worth pursuing, and explore them side by side on a canvas.

Linear chat works well for a single line of inquiry, but different directions get tangled in one history. Loom gives each branch its own conversation and context, with project files, agent tools, and local agent sessions in the same workbench.

<p align="center">
  <img src="assets/intro-chat.png" alt="A Loom conversation comparing courtyard cooling options with an inline chart and research directions" width="960">
</p>

<p align="center">
  <img src="assets/intro-canvas.png" alt="The same conversation on Loom's canvas, with separate branches for shade trees and a removable canopy" width="960">
</p>

## What you can do with Loom

### Turn a conversation into a research canvas

- **Follow different lines of inquiry.** Select a passage in a reply to start a branch, or open a separate research task from a direction the agent proposes. Branches keep their links to the source as you switch between chat and canvas.
- **Decide what a branch takes with it.** Start from the selected passage instead of the entire parent history. Attach ancestor context when you need it, and choose a model and reasoning level per branch.
- **Keep long conversations navigable.** Jump back to earlier questions, keep long pasted text in cards, and compact context manually or automatically without losing the original messages. Inspect each node's budget and usage, and use Trace to review context assembly, compaction, and tool calls.

### Explore results and make choices in the reply

- **Interactive replies.** Agents can present charts, data tables, and forms inline. Depending on the research card, choose an option to continue the conversation or open a new branch.
- **Visible outputs.** Images generated and registered by the agent can appear inline. Preview supported table files or locate other generated files from the message.
- **A readable record of the work.** Streaming replies group reasoning and tool activity by turn. Expand the group for tool results, approvals, and errors without crowding the conversation.

### Work with an agent inside a project

- Organize sessions and files by project, search directories, preview text and images, or edit code with Monaco. Reference project files and attach images when composing a message.
- Agents can read and edit files, run commands, calculate, access the network, and make task plans. File access checks project scope, paths, and symlinks; out-of-scope, network, and destructive operations can require separate approval.
- Use global and project-scoped Skills and MCP. Enable Skills per branch or restrict them to manual invocation. User and project memories are stored as Markdown, and candidates can be reviewed before activation.
- Manage models and authentication in Settings using built-in models, the Models.dev catalog, or custom entries. API keys and tool execution stay in the Electron main process.

### Use Claude Code and Codex in the workstation

- **Sessions started in Loom:** Start or resume Claude Code and Codex sessions in a project, send text and images, switch models, follow streaming output, handle approvals, or interrupt a run. Available controls depend on the tool and model.
- **Sessions started in a terminal:** Preview local session history read-only, without taking over running terminal sessions.

## Install and run

Look for installers on [GitHub Releases](https://github.com/onenameneo/Loom/releases). Preview packages without platform signing may trigger security warnings on macOS or Windows. If no installer is available, run Loom from source.

The build environment uses Node.js 22 and pnpm 11. On macOS, Loom requires macOS 13 or later. After launch, add a provider, model, and authentication details in Settings.

```bash
pnpm install
pnpm dev
```

Common commands:

```bash
pnpm typecheck   # Type-check the application
pnpm test        # Run tests
pnpm build       # Build the application code
pnpm dist:mac    # Build a macOS package
pnpm dist:win    # Build a Windows package
pnpm dist:linux  # Build a Linux package
```

Local installer artifacts are written to `dist/`. To regenerate both README screenshots, run `pnpm screenshots` in a desktop session. It uses fictional data in an isolated Loom profile; no account or model API key is needed.

### MCP configuration

- Global configuration lives at `~/.loom/mcp.json`. Registered projects can use `<project-root>/.loom/mcp.json` in the active project context. The file is created on the first project-scoped save.
- A project entry with the same ID shadows that global server without inheriting its transport, environment, or credential references. Global denials, stricter approval rules, and the global disabled state still apply.
- Local stdio servers require consent per scope, stored in user-local state. Use environment variables, Loom Secret, or OAuth references instead of putting raw tokens in configuration files.

## Versioning and releases

Loom is in `0.x` preview. `0.1.0` is the first release baseline: fixes go into `0.1.x`, and the next batch of user-visible features or compatibility changes goes into `0.2.0`. Document local data migrations and rollback limits in the corresponding release notes.

To try a macOS ARM64 package without publishing a release, run **Build** from GitHub Actions or push a branch under `build-preview/`. Download the DMG from the run’s Artifacts section; no tag is needed.

Set the version in the root `package.json`, merge to `main`, and push a matching tag (for example, `v0.1.0`). GitHub Actions builds the packages into a draft release. Verify that the expected artifacts are present and that the app installs and launches before publishing the draft. Never move a published tag; ship fixes in a new version.

## Tech stack and related projects

Electron · React · React Flow · TypeScript · pi-mono · SQLite · Monaco Editor · MCP

- `src/main/`: Electron main process, agent runtime, tools, MCP, memory, and persistence.
- `src/preload/`: the IPC bridge between the main process and the UI.
- `src/renderer/`: conversations, canvas, workstation, and settings.
- [BLUEPRINT.md](BLUEPRINT.md): product direction, architecture, and roadmap (in Chinese).
- [Loom Chat](https://github.com/onenameneo/dsh-plugin-loom-chat): a branching canvas for the DSH web client, with independent history, drafts, and runtime state for each branch.
