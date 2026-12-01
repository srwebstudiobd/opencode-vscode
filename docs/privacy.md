# Privacy policy — OpenCode (unofficial) for VS Code

This policy covers the two VS Code extensions from this project: **OpenCode (unofficial)** (`sr-web-studio.opencode-unofficial`) and its companion **OpenCode Voice (unofficial)** (`sr-web-studio.opencode-voice`). They are published by **SR Web Studio** ([srwebstudio.com](https://srwebstudio.com)).

**Effective 1 December 2026.**

The short version: these extensions are a VS Code sidebar interface for an OpenCode server that **you** run. Your sessions, files and prompts stay between VS Code and that server. SR Web Studio has no server of its own, receives nothing from the extensions, and collects no telemetry.

## Who we are

SR Web Studio builds these extensions. They are unofficial: "OpenCode" is the name of a separate project, and these extensions are not affiliated with, endorsed by or supported by the OpenCode team.

Contact: [GitHub Issues](https://github.com/sr-web-studio/opencode-vscode/issues) of the project. That is the only support channel; there is no account, no sign-up and no mailing list.

## What the extensions talk to

- **Your OpenCode server.** By default the main extension connects to OpenCode's local background service on your computer. If you set `opencode.serverUrl`, it connects to that address instead and sends the password you stored in VS Code's `SecretStorage` as HTTP Basic authentication.
  Plain `http://` is allowed for local or private-network servers; over `http://` traffic on that network is unencrypted, so use `https://` or a private tunnel such as Tailscale on untrusted networks.
- **Voice input, on-device engine (default).** The first time you use voice input, the companion downloads the sherpa-onnx speech engine from the npm registry and the speech models from Hugging Face into its own storage folder on your computer, checking each download against a pinned SHA-256 checksum. After that, audio is recognised locally on your computer and never leaves it.
- **Voice input, Soniox engine (optional).** If you choose the `soniox` engine and provide your own Soniox API key (kept in VS Code's `SecretStorage`), your speech is streamed to Soniox while you record (`wss://stt-rt.soniox.com`) and a short-lived key is requested from `api.soniox.com`. Soniox's own terms and privacy policy apply to that audio. Do not use this engine if you do not want your voice sent to them.

## What is stored locally

- **Credentials:** your remote server password (if set) and your Soniox API key (if set) are kept in VS Code's `SecretStorage`.
- **Workspace and global extension state:** open session tabs, session/inbox layout choices and unsent prompt drafts are kept in VS Code workspace/webview state.
- **VS Code Settings Sync:** if you have VS Code Settings Sync enabled, VS Code may synchronise your pinned session IDs and your chosen "Enhance prompt" model between your machines inside your Microsoft or GitHub account.
- **Downloaded speech models:** stored inside the OpenCode Voice companion's global storage directory until you remove them with **OpenCode Voice: Remove Downloaded Languages** or uninstall the extension.

## Telemetry

There is no telemetry, analytics or crash reporting in either extension.

## Retention and deletion

- Sessions, messages and files live on your OpenCode server; delete a session from VS Code or OpenCode directly.
- Clearing your stored secrets (**OpenCode: Clear Server Password**, **OpenCode: Clear Voice API Key**) or uninstalling the extensions removes the stored credentials and extension state.
- There is no account with SR Web Studio, so we hold no user data to delete.

## Changes

If this policy changes, the new version replaces this page and the effective date above changes with it. The page lives in the project's repository, so its history is public.

## Not affiliated with the OpenCode team

OpenCode belongs to the OpenCode team. These extensions are unofficial and are not affiliated with, endorsed by or supported by them.
