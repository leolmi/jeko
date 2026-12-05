---
layout: default
---

**English** · [Italiano](./it/)

Jeko is a desktop app for Windows, Linux and macOS (preview) that manages your projects and works on them with your **Agent** (currently Claude Code), following development workflows of your choice. Everything stays on your computer: no cloud, no account.

[Download the latest version](https://github.com/leolmi/jeko/releases/latest)

<video src="./jeko-demo.webm" poster="./jeko-progetti.png" controls muted playsinline style="width:100%"></video>

## What it does

- **Chat**: Jeko opens here. Say what you want to do and the Agent finds the project and starts the task; you can keep writing while it works.
- **Projects**: the list of projects you follow, each with its own workflow and the Agent's model and effort.
- **Workflows**: development steps in YAML (agents, checks, approval gates), versioned.
- **Runs**: the Agent works one turn at a time; when needed it asks you a question or stops at a gate and waits.
- **Notes**: ideas and problems jotted down on the fly, per project or without one; when you want, they become a task (or a new project) in one click.
- **New projects**: the AI creates them from a template, then they join the list by themselves.
- **Project knowledge**: in each project's `.jeko/` (description, commands, notes), kept up to date by the workflows.
- **Remote access**: follow and manage tasks from your phone, with encrypted messages ([how to set it up](./remote-access.html)).
- **Automatic updates** from GitHub releases.

![Workflow](./jeko-workflow.png)

## Installation

1. You need **Node ≥ 22**, **Git** and an **Agent** on the PATH (currently Claude Code).
2. **Windows**: download the zip from the [latest release](https://github.com/leolmi/jeko/releases/latest), extract it to a folder and run `jeko.exe`. There is nothing else to install.
3. **Linux and macOS (preview)**: run

   ```sh
   curl -fsSL https://github.com/leolmi/jeko/releases/latest/download/install.sh | sh
   ```

Later versions arrive on their own (Options → Version and updates).

![Statistics](./jeko-statistiche.png)

## Data

It lives in `%LOCALAPPDATA%\jeko\data` on Windows, `~/.local/share/jeko/data` on Linux and `~/Library/Application Support/jeko/data` on macOS. To back it up, just copy the folder while Jeko is closed.

## For developers

Packages, commands and structure are in the [README](https://github.com/leolmi/jeko#readme).
