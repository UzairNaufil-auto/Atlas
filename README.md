# Atlas 1.0.1

A personal AI agent for Windows, built from scratch, with a gold particle orb that follows what it is doing. It reads and edits files, runs commands, searches the web, controls a browser and asks before it changes anything.

![Atlas main window](docs/screenshots/main.png)

## Features

- **Agent loop with tools:** files, search, shell commands, web search and page reading, GitHub downloads.
- **Approval first:** writing files, running commands and every browser action need your consent.
- **Planning forms:** radio buttons and checkboxes to narrow down what you want, then a plan.
- **Page checks:** opens a page it built, reads errors, looks at screenshots and fixes it.
- **MCP servers:** add more tools; a Playwright browser is one click.
- **Memory, sessions and skills** stored as plain files on your computer, with five starter skills.
- **Undo** for file edits, automatic summarising of long chats, Windows notifications.
- **Providers:** Google Gemini, OpenRouter or any OpenAI-compatible server.

| Setup | Planning questions |
|---|---|
| ![Setup window](docs/screenshots/setup.png) | ![Question form](docs/screenshots/questions.png) |

## Install (Windows 10 or 11, 64-bit)

Download `Atlas-Setup-1.0.1.exe` from **Releases** and run it. As it is the latest release of Atlas with bug fixes in it. It is not code-signed, so Windows may warn you; continue only if you got it from this repository. A setup window then asks for your language, AI provider key, preferences and workspace folder.

You need your own API key. The provider's prices, terms and minimum age apply, and your messages are sent to it. Voice is not part of 1.0.0.

Your data is in `%APPDATA%\Atlas`, your workspace is `Documents\Atlas`, and keys are stored encrypted.

## Safety

- File tools are limited to the workspace folder.
- **Shell commands and MCP servers are not limited.** They run with your full user rights, so read each request before allowing it.
- Web pages and downloads can contain text that tries to steer the model. Do not approve what you do not understand.

## Run from source

Needs Node.js 22.12 or newer.

```
npm install
npm run app     # desktop window
npm start       # terminal version (needs a .env file, see .env.example)
npm test        # 90 tests against a stand-in model, no key needed
```

Build the installer on Windows with `npm run dist`. On Linux, run `npx electron-builder --win dir --x64` and then `python3 build/make_installer.py <folder with WinShell.dll>` (needs `makensis`).

## Layout

```
desktop/   Electron window, setup screens, page checker
src/       agent loop, tools, memory, sessions, MCP, providers
assets/    starter skills
build/     icon and installer script
test/      automated tests
```

## Status

1.0.0 is the first release. It has been installed on one Windows computer; other setups are untested. Next: voice.

## Credits and licence

Designed, directed and tested by Uzair Naufil (UZU_BUILDZ). The code was written with Claude (Anthropic).
MIT licence, see [LICENSE](LICENSE). Third-party packages keep their own licences.
