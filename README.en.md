# Mcode

<div align="center">
  <img src="public/logo/icons/1024x1024.png" alt="Mcode" width="128" height="128" />
</div>
<p align="center">
  <a href="README.md">简体中文</a> | English ·
  <a href="https://mcode.hjh.im/en">Website</a> ·
  <a href="https://mcode.hjh.im/en#downloads">Download</a>
</p>

> **Unofficial notice**: Mcode is an **unofficial community fork** of [ZCode](https://github.com/zai-org/ZCode) (Apache License 2.0). It is **not affiliated with, endorsed by, or authorized by** Z.ai / Zhipu AI or the official ZCode project. "ZCode", "Z.ai", "Zhipu" and "GLM" are trademarks of their respective owners and are mentioned only to describe compatibility. Signing in with a Z.ai account, Coding Plan subscriptions and related services are subject to Z.ai's terms of service; their availability is decided by Z.ai and is not guaranteed by this project. See [REBRAND.md](REBRAND.md) for the list of modifications and [LICENSE](LICENSE) for the original license.

Mcode is an AI coding workspace with desktop, browser, and terminal interfaces. This repository contains the clients, backend services, shared UI, and Agent CLI and runtime source code.

> Mcode is a renamed build of the open-source [zai-org/ZCode](https://github.com/zai-org/ZCode) project (Apache-2.0). Only the product
> name, branding assets and core identifiers were changed; features are unchanged and Z.ai / BigModel sign-in, Coding Plan and the
> official plugin marketplace keep working. See [REBRAND.md](REBRAND.md) for what was renamed and what was intentionally kept.

## Download

Get the latest installers from the website **<https://mcode.hjh.im/en>** ([all versions](https://mcode.hjh.im/en/releases); also attached to this repository's [Releases](https://github.com/MAXHONG/mcode/releases)):

| Platform              | File                          |
| --------------------- | ----------------------------- |
| macOS (Apple Silicon) | `Mcode-<version>-mac-arm64.dmg` |
| macOS (Intel)         | `Mcode-<version>-mac-x64.dmg`   |
| Windows x64           | `Mcode-<version>-win-x64.exe`   |
| Windows ARM64         | `Mcode-<version>-win-arm64.exe` |
| Linux x64 / ARM64     | `.deb`, `.rpm`, `.AppImage`, `.pkg.tar.zst` |
| CLI / Web (headless)  | `mcode-<version>.tar.gz` + `install.sh` (Node.js 24+) |

The macOS installers are signed with a Developer ID and notarized by Apple, so they open normally. If macOS says the developer cannot be verified or the app is damaged, you probably have an early DMG; download the latest version from the website and replace the app. The Windows installers are not code-signed; choose "More info → Run anyway" in SmartScreen.

### Headless Linux server (Web mode)

```bash
# Requires Node.js 24+
curl -fsSL https://mcode.hjh.im/install.sh | sh
export PATH="$HOME/.local/bin:$PATH"
mcode --web --host 0.0.0.0 --port 3030 --no-open --workspace ~/project
```

Open the token-bearing URL printed in the terminal from any browser on the same network. For offline installs, download `install.sh` and `mcode-<version>.tar.gz` first, then run `MCODE_DIST_ARCHIVE=./mcode-<version>.tar.gz sh install.sh`. Model setup, systemd autostart and security notes: [docs/linux-headless-web.md](docs/linux-headless-web.md) (Chinese).

### Auto-update

The desktop app periodically checks the website feed `https://mcode.hjh.im/download/latest/` (per-platform `latest*.yml`). Windows downloads in-app and installs on restart. On Linux (from v4.2.1), "Restart to update" first installs the package while the app is still running (system authorization prompt for deb/rpm/pacman, file replacement for AppImage) and verifies the installed version, and only then restarts into the new version; if authorization is cancelled or installation fails, the app keeps running and the update window shows the reason, a copyable manual install command and a retry button. macOS downloads in-app and installs in place when you click "Restart to update"; unsigned builds you compile yourself can set `MCODE_MAC_SIGNED_UPDATES=0` to open the website download page instead. From v3.15.6 the app checks the website. v3.15.2 – v3.15.5 still read GitHub Releases (the repository is now public, so this works) and will auto-update to v3.15.6 first, then switch to the website; v3.15.1 and earlier have no auto-update and need one manual install from the website. The website source lives in the private repository `MAXHONG/mcode-web`; the release workflow syncs each Release to its R2 bucket with `scripts/ci/fix-update-manifests.mjs` and `scripts/ci/publish-website-release.mjs`.

## Updates

- 2026-12-30 · v4.8.0 — **Add more connectors with plugins**. Besides the built-in DingTalk and Feishu, you can now install connectors that others have written, from the plugin marketplace in **Settings › Connections**, and sync documents from more products to the Library. The first one is for WebDAV drives (Nutstore, Nextcloud, ownCloud and NAS devices with WebDAV); it only reads and never changes files on the drive. AI can only read documents that come from a plugin connector, so the document assistant can't edit them, and web sign-in opens in your own browser. Installing a connector does not let it run: you first see who made it, what it does and where it says it connects, and can sign in only after you allow it. If a later version asks for more, it stops until you allow it again. You can also write your own with the [developer guide](docs/connectors/connector-plugin-guide.en.md). **mcode cannot restrict a plugin's network access, or keep it away from other services on your computer**, so allow only those you trust. Plugins were run on Windows, macOS and Linux against a simulated drive, but **never with a real drive account**. See the [connector plugin spec](docs/connectors/2026-12-23-connector-plugins-spec.md) (in Chinese).
- 2026-12-24 · v4.7.1 — **Connect DingTalk or Feishu in one go, and read documents with AI**. Click **Connect** once, scan the code and approve twice on the official page; Mcode then picks your own documents and the knowledge bases you can see and starts syncing in the background. Every approval is saved right away, so quitting halfway loses nothing. Receiving messages is now turned on separately in the **Inbox**, and access to online sheets is requested only when needed. With a DingTalk or Feishu document open, click **Read with AI** to ask about the whole document beside it; a note counted by the program under each answer says how much was read and what was not. The text is read through the official APIs with your account only after you ask, and is sent to the model you chose; the AI does not look at the page you have open. **With real accounts, only DingTalk sign-in and listing knowledge bases have been verified**; the rest has not. See the [connectors spec](docs/connectors/2026-12-23-connectors-spec.md) and the [document assistant spec](docs/document-assistant/2026-12-23-document-assistant-spec.md) (both in Chinese).
- 2026-12-24 · v4.7.0 — **Document assistant: tell AI in one sentence what to change in your DingTalk and Feishu documents**. Pick a document in **Library › Document assistant**, or open a company document in the desktop app and click **Open editor**, then say what you want done. AI reads the document and shows a plan with what it will change, how many places, and before-and-after examples. You approve once and it works through to the end, then reports item by item what was done, what was skipped and why, and what is left for you. It can filter, fill in cells, add rows, rewrite paragraphs and handle comments, and sort DingTalk spreadsheets; deleting, clearing and rewriting most of a document each need a separate tick. If it is stopped or interrupted, say “continue” and it picks up from what is left. You can undo individual changes for 30 days, and restore a whole DingTalk document or spreadsheet within 3 days. Changes go through the official APIs under your name, and the relevant content is sent to the model you chose for the Library; the AI does not look at the page you have open, and phone remote control does not include the assistant. On desktop, the official DingTalk and Feishu sign-in pages now open right inside mcode, where you can scan a QR code or use your password. **This has not been verified with real DingTalk or Feishu accounts or a real model yet**. See the [document assistant spec](docs/document-assistant/2026-12-23-document-assistant-spec.md) (in Chinese).
- 2026-12-24 · v4.6.1 — **macOS and Windows packages are back**. Two file names in 4.6.0 differed only in case, which broke the macOS and Windows builds, so only Linux packages were published. This release covers all three systems with the same features as 4.6.0, and the pre-merge checks now catch such names.
- 2026-12-23 · v4.6.0 — **An inbox for the DingTalk and Feishu messages that need you**. Authorize messages for a signed-in account in **Settings › Connections** and an **Inbox** appears in the sidebar. It covers direct messages, mentions and replies to you by default; once you choose a model it sorts them, writes summaries and to-dos, and drafts replies. AI drafts are sent only after you read and confirm them, and sending needs its own permission. You can also turn on fixed auto-replies one rule at a time, using your own exact wording, or ask DingTalk agents that accept direct messages (experimental, off by default). Remote control on your phone can read messages, edit drafts and confirm sending. Messages are stored on your computer for 30 days by default (unfinished ones for up to 90), and none are sent to a model until you choose one for the inbox. **This has not been verified with real DingTalk or Feishu accounts yet**. See the [inbox spec](docs/inbox/2026-12-23-inbox-spec.md) (in Chinese).
- 2026-12-23 · v4.5.0 — **Sign in to DingTalk and Feishu, and company documents flow into the Library**. Sign in with your own account in **Settings › Connections**, approve access on the official page and pick knowledge bases; mcode lists their documents, records the key points, and answers name the document they came from. No admin is needed to connect, and companies with their own single sign-on (CAS) also go through the official page, though an admin can turn this kind of access off. You can also open DingTalk and Feishu documents and company agent pages in the right pane, side by side with the conversation, and expand them for editing; these pages use a separate sign-in that the AI cannot see. No document content is sent to a model until you choose one for the Library. **This has not been verified with real DingTalk or Feishu accounts yet**; if something goes wrong, the Connections page shows why. See the [connector spec](docs/connectors/2026-12-23-connectors-spec.md) and the [company sites spec](docs/browser-use/2026-12-23-company-sites-spec.md) (in Chinese).
- 2026-12-23 · v4.4.0 — **New Library**. Import company documents (Word, Excel, PDF, Markdown, CSV, HTML or plain text) from **Library** in the sidebar, and AI records the key points of each one along with where they came from. Turn on **Company docs** in the composer and ask a question; every item in the answer links to the document and section it came from. Counts in spreadsheets are calculated by the program, and documents that could not be read or are still being processed are listed under the answer. Nothing is sent to a model until you choose one for the Library, and the AI that reads your documents has no shell or network access. Document cards, key points and answers stay on the computer that runs mcode; phone remote control does not include the Library yet. See the [Library spec](docs/library/2026-12-22-library-spec.md) (in Chinese).
- 2026-12-22 · v4.3.2 — **Security fixes.** Saved credentials for remote MCP servers are now bound to the authorization server you signed in with. If a server switches to a different one, the credentials are not sent there and you are asked to authorize again. Fixed a command injection risk when starting local MCP servers on Windows. Upgraded Electron to 44.13.3 along with dependencies that had high-severity vulnerabilities. Deferred items and reasons: [dependency notes](docs/security/dependency-vulnerabilities.md) (Chinese). In-app updates now verify update signatures, see [update signing](docs/update-signing.md) (Chinese).
- 2026-12-22 · v4.3.1 — **Fixed conversations in the Web version.** In 4.0.1 – 4.3.0, `mcode --web` treated its own machine as a remote device, so creating or continuing a task failed with `project.remote-project-required` or `project.host-offline`. The first start after upgrading moves existing projects, tasks and automations back to the local machine. If you downgrade to one of those versions, its Web UI will not show them until you upgrade again. **Updates and releases:** clients can now verify signed update manifests, but signing is not enabled yet. Fixed a dependency install race that left some releases without installers for every platform. Every pull request is now checked before merging.
- 2026-12-14 · v4.3.0 — **Explore MCP tools in Settings.** Expand a server to see tool names, descriptions and app-only labels. Search by name or description. Ready servers now report their tools while slower servers connect. Adding a server to an active session no longer waits for unrelated handshakes. Fixed Windows paths with spaces, custom `Path` overrides, inconsistent home directories and a race when multiple agents prepare bundled npm. Standalone Web now reads and writes MCP settings on its server. Failed saves leave the previous settings intact and show an error. Both Favorites and the reply dialog now offer a working five-second Undo button. Restored the thought summary option in Gemini 4 generateContent requests.
- 2026-12-10: v4.2.1 — (1) **Fixed Ubuntu / Linux desktop "Restart to update" leaving the old version running**: root cause (confirmed in Docker) was that the old flow shut down services first and then ran pkexec synchronously during quit, so a cancelled/denied authorization silently relaunched the old version; worse, instances started by Electron `app.relaunch()` carry `NoNewPrivs=1`, after which pkexec always fails with `must be setuid root`, creating an "update → restart → still old" loop; a failed `dpkg -i` followed by a successful `apt-get -f` was also treated as success. Installation now completes and the installed version is verified while the app is still running; only then does Mcode quit and start the new version in a way that preserves privilege escalation. On failure the app stays open and the update window shows the reason, a manual command and a retry button. **Linux users on 4.0.17 / 4.2.0 need one manual step**: fully quit Mcode, reopen it from the app menu and update again, or download and run `sudo apt install ./Mcode-4.2.1-linux-amd64.deb` (`arm64.deb` on ARM); in-app updates work normally afterwards; (2) **Redesigned Favorites UI**: two-pane list + detail layout, tag filtering and search, storage folder menu, bookmarked state on reply buttons, favorites hidden under mobile remote control, full zh/en strings; the favorites service now serializes writes, dedupes per message and on restore, and caches its index; (3) **Hardened Linux Web online update / `mcode update`**: mandatory SHA-256, SemVer-compliant prerelease comparison, streaming download with idle timeout, old release cleanup, and a toast when the Web update download fails; (4) **Computer Use fixes**: in-process credentials on Linux / Windows, Linux standalone CLI mode, AT-SPI state bits, lease idle TTL, ordered snapshot eviction, Linux input exit-code checks, Wayland portal and D-Bus timeouts, clipboard image restore, `set_value` foreground guard, Windows UIA `select_text`, and safer daemon lookup; (5) environment load monitor retry backoff and i18n.
- 2026-12-09: v4.2.0 — Synced upstream ZCode `v4.1.2` + `v4.2.0` (commit `82a618d4`), bringing 50+ stability/security fixes and major features while **preserving 100% of Mcode's customizations, privacy hardening, and auto-update/restart safeguards**: (1) Upstream features: remote project worktree management, side-panel preview for text/PDF/video/Office attachments with paginated reading for >10-page PDFs, shared MCP process toggle per project, browser tasks controlling local Chrome/Edge, Git quick commit/push menus, opening files with Mcode into the current session, Google Interactions protocol & Gemini 4 / MiniMax M4 / TokenHub templates, attachment limit raised to 10, and 5 new UI locales; (2) Upstream fixes: reduced agent repetition loops, Windows uninstall/update manifest validation, recoverable upgrade migrations, confirmation before modifying memory files in default mode, workflow script command validation, project memory path after changing data directory, special-character session hangs, dark/light code block refresh, Linux rounded-corner clipping, SFTP disconnect hangs, `.ts` video misdetection, and more; (3) **Auto-update & Mcode regression audit**: verified `https://mcode.hjh.im/download/latest/` update feed, skipped z.ai force-update gate, Windows unsigned in-place restart guard (`shouldVerifyWindowsUpdateSignature()`), macOS in-app updates, 3-minute poll interval, Linux Web `/api/web-update/*` + `mcode update`, Local Favorites & `.md`/`.txt` export, native Rust `mcode-cua-daemon`, login-free first-launch model setup, live environment load monitor, and all privacy guards remain intact.
- 2026-12-09: v4.0.17 — Added Local Favorites & Answer/Conversation Export (`.md` / `.txt`) across Desktop and Linux Web: (1) added Bookmark (custom title, multi-tags, project tag suggestions, note, pin) and Export (`.md` / `.txt`) buttons to every assistant reply; (2) added Export Conversation (`.md` / `.txt`) to the chat header; (3) added a dedicated Favorites view in the left navigation with full-text search, multi-tag filtering, pinning, Markdown preview/editing, one-click reuse in a new task, batch bundle export, and custom storage folder selection; (4) entries are atomically persisted as open YAML-Frontmatter `.md` files in `~/.mcode/favorites/` (preserved across updates/reinstalls, Obsidian/VS Code compatible) with `.trash/` soft-delete and 5-second undo.
- 2026-12-09: v4.0.16 — (1) **Skip forced Z.ai login gate on first launch**: fresh installs without configured models now enter the main app and open Model Settings directly so users without a Z.ai/BigModel account can configure OpenAI / Anthropic / Gemini / Ollama / custom providers right away and sign in later if desired; (2) **Shortened automatic update check interval to 3 minutes** across both Desktop and Linux Web; (3) **Added one-click online self-update for Linux Web (`mcode --web`) and `mcode update` CLI command** with SHA-256 verification and seamless in-place restart; (4) **Rebranded CLI TUI ASCII banner from `ZCODE` to `MCODE`**, replaced remaining `zcode.z.ai` links across locales/share pages, and clarified CLI model setup hints.
- 2026-12-09: v4.0.15 — Hardened cross-platform reliability & edge-case safety of the native Rust Computer Use daemon (`mcode-cua-daemon`): (1) fixed Linux (`zbus` runtime features / D-Bus types) and Windows (`PrintWindow` module import) cross-platform builds verified across all three targets; (2) enabled Per-Monitor DPI Awareness V2 on Windows to prevent high-DPI pointer drift; (3) subscribed to `xdg-desktop-portal` `Response` via `handle_token` before invoking Screenshot to eliminate Wayland signal race deadlocks; (4) scoped `state_id` per app in multi-app sessions, enforced foreground guard on `paste`, added fast blank-frame sampling detection, and auto-restarted the daemon on request timeouts.
- 2026-12-09: v4.0.14 — Upgraded to a unified native Rust cross-platform Computer Use engine (`mcode-cua-daemon`, ~700KB standalone binary): (1) persistent NDJSON daemon eliminates subprocess cold starts (~4ms app enumeration, ~5ms delta AX observation on macOS); (2) native 4-tier control ladder across macOS (`AXUIElement` + `CGWindowList` + `CGEvent`), Windows (COM `IUIAutomation` + `PrintWindow` + `SendInput`), and Linux (pure-Rust `zbus` `AT-SPI2` + `xdg-desktop-portal` Wayland + `x11rb` X11); (3) 100% v3 SDK contract parity including frozen native handles for background-safe actions, semantic pruning & tree delta diffing, HiDPI `frame_id` coordinate mapping, `[effect_evidence unchanged]` detection, and clipboard preservation; (4) wired into 6-platform CI release bundling.
- 2026-12-08: v4.0.13 — (1) Fixed duplicate identical "Start Plan" entries in Model Settings after login: only the Start Plan matching the signed-in account region is shown, and labels/icons are now clearly distinguished as `Z.ai Start Plan` and `BigModel Start Plan` while keeping both `Z.ai` and `BigModel` top-level sign-in entries; (2) Enabled end-to-end Computer Use on Ubuntu / Linux Desktop: lifted Linux UI gates across Settings, Plugins, and Composer entry, wired the open-source `@mcode/mcode-cua` in-process runtime into Desktop Host and `node-repl-host`, and added AT-SPI2 window enumeration and GNOME Wayland screenshot fallbacks.
- 2026-12-08: v4.0.12 — Improved Anthropic "Discover Models" handling: when a `/v1` base URL returns 404 on `/v1/models`, automatically falls back to `/models` without `/v1`; if all candidates return 404 (the endpoint does not expose a `/models` list), displays an actionable message guiding the user to add model IDs manually with Smart Config.
- 2026-12-08: v4.0.11 — Fixed missing thinking/reasoning summaries for Gemini and recent Claude models under Smart Config: (1) Added `"includeThoughts": true` to `generationConfig.thinkingConfig` for native Google Gemini models (Gemini 3/4 and Gemini 2.5); (2) Added `"display": "summarized"` to `thinking` (`type: "adaptive"`) for Claude 4.6/4.7/4.8/5/5.5 models (e.g. `claude-opus-5-5`, `claude-sonnet-5-5`) over `anthropic-messages` where Anthropic defaults to omitted thinking; (3) Fixed `composeMcodeModelRules` rule insertion order so Mcode `modelApiRules` are placed after all upstream `.*` catch-all rules instead of before them.
- 2026-12-08: v4.0.10 — (1) Fixed Windows in-app "Restart to update" silently doing nothing after downloading: unsigned community Windows builds now skip the Authenticode signature gate (while keeping HTTPS + `latest.yml` SHA-512 verification) and show a toast error if install handoff fails (Windows users on v4.0.0–v4.0.9 need one manual installer update to v4.0.10, after which in-app restart-to-update works normally); (2) Replaced the leftover dot-matrix `Z` glyph in the chat "Working" loading orb animation with Mcode's `M` glyph.
- 2026-12-07: v4.0.9 — Comprehensive Windows startup performance, CPU usage, and EDR/antivirus compatibility improvements: (1) Switched preinstalled document tools (Python/LibreOffice/Pandoc) to opt-in by default so startup no longer extracts 1GB+ unsigned binaries in the background; (2) Made Windows Explorer context-menu registration idempotent with a persisted fingerprint and sequential execution instead of spawning 8 concurrent `reg.exe` processes on every launch; (3) Removed Windows `powershell.exe` WMI queries from the live environment load monitor (kept enabled by default), downgraded its RPC success log to `debug` (zero disk writes), relaxed polling to 5s, and paused polling when unfocused or hidden; (4) Skipped background 200k-file directory scanning and 10s process telemetry sampling when telemetry is disabled; (5) Filtered noisy build/dependency directories (`node_modules`, `.git/objects`, `.next`, etc.) in recursive file watchers.
- 2026-12-07: v4.0.8 — (1) Extracted Mcode model rules into a standalone managed layer (`packages/provider/src/mcode-model-rules/`) composed right after the catch-all baseline so upstream specific rules take precedence while upstream config updates no longer drop Mcode rules; (2) Fixed 5 schema validation errors when saving models, switched model discovery to emit valid sparse overrides with accurate specific-rule matching, and triggered image capability probing when no specific rule matches; (3) Completed Google Gemini (`google-generative-ai`) parameter mappings (`maxOutputTokens` and Gemini 3/4 `thinkingLevel`) and added adapter support for Gemini streaming first frames and proxy-wrapped error payloads.
- 2026-11-27: v4.0.7 — (1) Added native **Google Gemini protocol (`google-generative-ai`)** support powered by `@ai-sdk/google`, including the `Google Gemini (/v1beta/models)` API format option, streaming/tool-calling/multimodal execution, `/v1beta/models` discovery, and `generateContent` capability probing; (2) Upgraded manual "Add Model → Smart Config" (`resolveModelConfig`) to auto-recognize latest 2025/2026 model families (Gemini 2/2.5/3/4, Claude 4/4.5/4.6, GPT-5/o3/o4, Hunyuan `hy-latest`/`hy-flash-latest`, Qwen `qwen-max-latest`/`qwen3`/`3.5`, GLM-4.5–5, DeepSeek, Kimi K2, Doubao Seed, MiniMax M1/M2, Grok 3/4).
- 2026-11-27: v4.0.6 — Added a hover hardware details card to the real-time environment load monitor (sampled once per process with zero polling overhead), displaying CPU model/cores/spec (e.g. `Apple M4 · 10 cores · 4P+6E`), memory capacity/type/speed (e.g. `LPDDR5`, `DDR5 · 5600 MHz`), runtime environment, and hostname.
- 2026-11-27: v4.0.5 — Extracted the real-time environment load monitor into a standalone managed UI module (`packages/ui/src/env-load-monitor/`); refined macOS memory calculation via `vm_stat` to match Activity Monitor by excluding reclaimable file cache.
- 2026-11-27: v4.0.4 — Added ultra-lightweight real-time environment load monitor across Desktop (macOS/Windows/Linux) and Web: live CPU & memory progress bars in the sidebar footer, automatically distinguishing local host, Docker containers (cgroup v2/v1 limits), sandboxes, and remote hosts; zero child processes, 1s server-side cache, auto-pause when hidden, and one-click toggle.
- 2026-11-27: v4.0.3 — Upgraded "Discover Models" with 3-tier capability detection: gateway metadata parsing, expanded rules for latest multimodal families (`hy-latest`, `hy-flash-latest`, `qwen-max-latest`, `qwen-max-flash-latest`, etc.), and automatic lightweight 1x1 PNG vision & reasoning probing when adding unknown models.
- 2026-11-27: v4.0.2 — Enabled in-app download and seamless restart-to-update by default on signed & notarized macOS builds (no longer redirecting to the website); fixed macOS Computer Use `list_apps` process enumeration via JXA.
- 2026-11-27: v4.0.1 — (1) Removed region-based plugin hiding in Plugin Store and registered built-in `superpowers` plugin for a complete plugin catalog; (2) Added "Discover Models" across Desktop (macOS/Windows/Linux) and Web to fetch `/models` and auto-match built-in context/vision/reasoning parameters for one-click batch import; (3) Added cross-platform open-source Computer Use runtime supporting Ubuntu/Linux (X11/Wayland), macOS, and Windows.
- 2026-11-27: v4.0.0 — Synced upstream ZCode v4.0.0 (spanning v3.17.2 / v3.18.2 / v4.0.0, including preinstalled document tools, regional OAuth flow improvements, remote control & remote dev stability fixes, and expanded locale support). All Mcode customizations (self-hosted auto-update via `mcode.hjh.im`, self-hosted mobile relay `remote.hjh.im` Plan A, self-hosted remote-dev bundles Plan B, Linux Web password auth, DingTalk bot, Mcode branding) and privacy hardening are preserved.
- 2026-10-30: v3.17.1 — Synced upstream ZCode v3.17.1 (Electron 44, new remote-control V2 architecture, mobile logs / push, device list page). Mobile remote control still defaults to the Mcode self-hosted relay `remote.hjh.im` (relay V1, no sign-in needed to scan); the z.ai relay (V2, requires z.ai sign-in) remains as fallback. Remote development (SSH/WSL/Docker) components are now Mcode-named and self-hosted on mcode.hjh.im. Privacy hardening: only z.ai/Zhipu sign-in and model calls reach the network; issue feedback (log/screenshot upload), mobile push event reporting, conversation share publishing and default-enabled Sites are all turned off, and telemetry is off by default.
- 2026-10-22: v3.15.7 — New DingTalk bot channel: enterprise internal app in Stream mode (no public callback URL needed). Enter the Client ID / Client Secret in Bots, then send `/bind` in a direct chat. Supports direct chats, group @ replies, split long markdown replies, image / file / voice (speech-recognition text) input, numbered selections and scheduled-task result delivery; only one window keeps the connection. See `docs/bots.md`.
- 2026-10-22: v3.15.6 — Launched the website <https://mcode.hjh.im> (modelled on the ZCode site, Chinese / English, OS-aware downloads, release history; source in the private repository `MAXHONG/mcode-web`), with installers and update manifests hosted on Cloudflare R2. The desktop auto-update feed is now `https://mcode.hjh.im/download/latest/` (GitHub Releases of the private repository return 404 anonymously, so clients never saw updates). Unsigned macOS builds open the website download page. `install.sh` downloads from the website by default (`curl -fsSL https://mcode.hjh.im/install.sh | sh` works anonymously). The release workflow gains a "Publish to website" step (repository secrets `CLOUDFLARE_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`, scoped to the `mcode-releases` bucket only). Linux package homepage metadata and share texts now link to the website.
- 2026-10-20: v3.15.5 — Mobile remote control now uses the Mcode self-hosted relay `remote.hjh.im` by default (Cloudflare Worker + Durable Object, wire-compatible with the official relay V1, also serving the Mcode-branded phone page), so it no longer depends on z.ai keeping its relay open. A "Relay server" switch in the remote control dialog (or `MCODE_WEB_REMOTE_CONTROL_RELAY=zai`) falls back to the Z.ai official relay; device identities for the two relays are stored separately. Applies to desktop and the Linux Web build. See `deploy/remote-relay/README.md`.
- 2026-10-16: Unreleased (main) — Username / password sign-in for the Linux Web build: create an account on first visit with the token URL; afterwards the token URL can no longer sign a browser in. Change password / sign out from the sidebar account menu, or manage it on the server with `mcode passwd` (scrypt hashes, lockout after failures, signed sessions). Fixed the incomplete macOS app signature (since 3.15.1, a downloaded DMG reported the app as damaged on first launch): the whole .app is now ad-hoc re-signed at the end of packaging and checked with `codesign --verify --deep --strict`, failing the build otherwise. Mobile QR remote control for the headless Linux Web build: pairing and z.ai relay moved server-side (`@mcode/server`), QR entry in the Web sidebar, disable with `MCODE_WEB_REMOTE_CONTROL=0`. Fixed the QR page 404 caused by an `app_version` z.ai does not serve (now uses the upstream version). Headless docs updated (OAuth works on headless machines, stale FAQ removed).
- 2026-10-16: v3.15.4 — Ported upstream ZCode 3.15.3 fixes (login identity validation, repeated onboarding, onboarding check stuck on slow networks, some requests failing with parallel agents / consecutive model calls). Privacy hardening: feedback, screenshots and diagnostic logs are no longer uploaded to z.ai / Aliyun OSS (GitHub Issues + local log export instead), marketing popups are off by default, and ARMS / event reporting / Agent OTLP are only compiled in with an explicit `MCODE_ALLOW_TELEMETRY=1`. Settings always shows both Z.ai and BigModel Coding Plan; sign in to either one. New GitHub Pages workflow for a Mcode-branded mobile remote page (opt in with `MCODE_WEB_REMOTE_CONTROL_URL=mcode`).
- 2026-10-16: v3.15.3 — New CLI / Web bundle (`mcode-<version>.tar.gz` + `install.sh`, published with each Release) so headless Linux machines can run `mcode --web` for LAN browser access, with a systemd example and deployment guide. The "connect your account" login screen no longer blocks startup when a personal model provider (e.g. an OpenAI-compatible gateway) is configured. Web mode now always enables an access token, accepts `Authorization: Bearer`, rejects cross-site WebSocket upgrades (CSWSH) and compares tokens in constant time. `install.sh` verifies SHA-256, checks Node.js ≥ 24, and supports GitHub Releases and offline installs. `pnpm build:mcode` builds out of the box. The release workflow is read-only by default and build jobs no longer hold a writable token.
- 2026-10-15: v3.15.2 — In-app auto-update from GitHub Releases; Windows ARM64 and Linux x64/ARM64 installers; Mcode logo everywhere.
- 2026-10-14: Renamed ZCode v3.15.1 to Mcode v3.15.1.

## Releasing (maintainers)

**Release rule:** every version that passes verification without serious issues must be merged into `main`, have README / docs / version updated, and be published as a GitHub Release. When syncing upstream ZCode, explicitly audit and record in release notes that Mcode's auto-update feed (`https://mcode.hjh.im/download/latest/`), skipped z.ai force-update gate, Windows unsigned in-place restart guard (`shouldVerifyWindowsUpdateSignature()`), macOS in-app updates, 3-minute poll interval, Linux Web `/api/web-update/*` + `mcode update`, and the Linux desktop install-first restart (never falling back to `app.relaunch()`) remain intact. See [AGENTS.md](AGENTS.md) (section 版本发布铁律) for the full checklist.

## Setup

Install Git, Node.js **24.14.0**, and pnpm **10.33.2**. [mise.toml](mise.toml) is the source of truth for tool versions. Run all development and packaging commands below from the repository root.

```bash
pnpm bootstrap
```

`pnpm bootstrap` installs workspace dependencies, prepares local desktop runtime assets, and runs `build:bootstrap`.

The Agent CLI and runtime source code lives in [apps/mcode-cli/](apps/mcode-cli/) as a regular directory included when you clone this repository. No separate checkout or Git submodule initialization is required.

Additional setup and build commands:

| Command                        | Purpose                                                                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install`                 | Install dependencies                                                                                                                |
| `pnpm prepare:desktop-runtime` | Prepare desktop runtime assets, including remote assets by default                                                                  |
| `pnpm prepare:remote-assets`   | Prepare remote runtime assets separately                                                                                            |
| `pnpm bootstrap:with-remote`   | Set up dependencies and local and remote assets, then build the relevant packages sequentially; skip the desktop application bundle |
| `pnpm build`                   | Recursively run each workspace package's build script, including its asset preparation steps                                        |

The default `bootstrap` skips remote asset preparation and is suitable for local desktop development. Run the corresponding preparation command when working with remote workspaces or validating remote distribution assets.

## Development and Usage

### Desktop

```bash
pnpm dev:desktop

# Use the test environment
pnpm dev:desktop:test
```

`pnpm dev:desktop` defaults to `pnpm dev:desktop:prod` and uses production service configuration. The startup script prepares local runtime assets, builds the desktop Agent, then starts Electron and source watchers.

Set `MCODE_DATA_BASE_DIR` to use a separate development data directory. For example, on macOS / Linux:

```bash
MCODE_DATA_BASE_DIR="$HOME/.mcode-dev-home" pnpm dev:desktop:test
```

### Web Development

Use development mode when editing Web or backend source code:

```bash
pnpm dev:web

# Set the backend workspace (macOS / Linux)
MCODE_SERVER_WORKSPACE=/path/to/project pnpm dev:web
```

This starts both the Web development server (default: `http://localhost:5173`) and the backend (default: `http://localhost:3030`). Open the Web development server in your browser. `/ws` and general `/api` requests are proxied to the local backend; `/api/v1/oauth/token` is proxied separately to the configured product service.

After changing Agent source code, run `pnpm --filter @mcode/cli... build` and restart the service. To validate the complete distribution, extract and run it as described under Packaging → Mcode CLI distribution below.

### Mcode CLI distribution

The command-line distribution includes the TUI, Web client, and Agent behind one `mcode` command. With no arguments it starts the TUI; a leading `--web` starts Web mode; all other arguments go to the existing Agent CLI. Both modes run locally without Electron.

```bash
# Start the terminal UI by default
mcode

# Start the Web interface
mcode --web

# Set the project and port without opening a browser automatically
mcode --web --workspace /path/to/project --port 3030 --no-open

# Show CLI or Web options
mcode --help
mcode --web --help
```

In Web mode, it uses the current directory as the workspace, listens on `127.0.0.1`, selects an available port, and opens a browser. **Since v3.15.3 an access token is always enabled** (including localhost): open the `?token=` URL printed in the terminal and the browser keeps it in a cookie; press `Ctrl+C` to stop the service. For LAN access, use `--host 0.0.0.0`. Fix the token with `--token` or `MCODE_WEB_TOKEN`, or disable it with `--no-token` (trusted single-user machines only). Scripts can call the API with `Authorization: Bearer <token>`. Cross-site browser WebSocket upgrades are rejected; when a reverse proxy uses a different host name, allow it with `MCODE_SERVER_ALLOWED_ORIGINS`. Headless Linux deployment: [docs/linux-headless-web.md](docs/linux-headless-web.md).

When starting the general Web service's HTTP entry directly, configure API/WebSocket authentication with `MCODE_SERVER_AUTH_TOKEN`. When creating the service programmatically, use the `authToken` option (and `allowedOrigins` for extra WebSocket origins).

See Packaging below for build instructions. `pnpm build:mcode` only creates the distribution; it does not replace an existing `mcode` on `PATH`. If the command still points to an older installation or another checkout, check it with `command -v mcode` on macOS / Linux or `where.exe mcode` on Windows.

### CLI Source Development

See the [CLI usage guide (Chinese)](apps/mcode-cli/docs/usage/README.md) for model configuration, non-interactive runs, tools and extensions, batch evaluation, and trajectory capture.

Use the source entry when developing the TUI or Agent:

```bash
pnpm --filter @mcode/cli dev --help
pnpm --filter @mcode/cli dev

# Build the CLI and its workspace dependencies
pnpm --filter @mcode/cli... build
node apps/mcode-cli/packages/cli/dist/mcode.cjs --help
```

This entry runs the Agent CLI directly and does not handle the distribution's `--web` switch. Use `pnpm dev:web` for Web development, or the extracted `bin/mcode.mjs` shown below to test the unified command.

### UI Plugin development

See the [UI Plugin guide](UI_PLUGIN.en.md) for the Excalidraw workflow, supported APIs, plugin installation and updates, and host debugging.

**Plugin PRs in `mcode-plugins` must declare whether they affect a UI Plugin and list the plugin names in the PR template.** See the [required plugin-type declaration](UI_PLUGIN.en.md#declare-the-plugin-type-in-pull-requests).

## Configuration

The root [.env.example](.env.example) provides sample service URLs and build configuration. Copy it to `.env` as needed and place local overrides in `.env.local`. Select the Desktop development environment with `dev:desktop:test` or `dev:desktop:prod`.

| Setting                              | Purpose                                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `MCODE_DATA_BASE_DIR`                | Base directory for application data, stored under its `.mcode/` subdirectory            |
| `MCODE_SERVER_WORKSPACE`             | Workspace path for the Web backend                                                      |
| `MCODE_BUILTIN_PROVIDER_CONFIG_FILE` | Path to a local provider configuration file; uses the built-in configuration when unset |
| `MCODE_DIST_BASE_URL`                | Download base URL used by the CLI distribution installer                                |
| `MCODE_WEB_TOKEN`                    | Fixed access token for `mcode --web`                                                    |
| `MCODE_SERVER_ALLOWED_ORIGINS`       | Extra browser origins allowed to open the Web server WebSocket (comma separated)        |

Runtime variables can be set explicitly in the environment of the startup command. See [config/README.md](config/README.md) for the default configuration shipped with the client.

## Packaging

See [third-party/README.md](third-party/README.md) for notice generation, distribution checks, and where the notices are included in each distribution.

### Desktop

```bash
pnpm bundle:desktop

# Set the target platform and CPU architecture
pnpm bundle:desktop -- --os win --arch x64

pnpm bundle:desktop -- --help
```

The default target is macOS arm64, and the default output directory is `packages/desktop/dist/`. `--os` accepts `mac`, `win`, or `linux`; `--arch` accepts `x64` or `arm64`. Packaging and signing require the tools and configuration for the target platform.

### Mcode CLI distribution

Run `pnpm build:mcode` to build the CLI/TUI, backend, and Web client, collect the TUI native libraries, workers, and runtime dependencies, then assemble the distribution. Running the distribution still requires Node.js; use the version specified in `mise.toml`.

By default `install.sh` downloads from this repository's latest GitHub Release (`https://github.com/MAXHONG/mcode/releases/latest/download/`). To self-host, set `MCODE_DIST_BASE_URL` in `.env`, `.env.local`, or the process environment, or pass `--base-url`:

```bash
pnpm build:mcode

# Self-hosted download URL (placeholder)
pnpm build:mcode --base-url https://downloads.example.com/mcode/

# Repackage existing Agent, backend, and Web build outputs
pnpm build:mcode --skip-build

# Show options for the version, output directory, and more
pnpm build:mcode --help
```

The version defaults to the root `package.json` version. Output is written to `dist/mcode/`:

- `releases/<version>/mcode-<version>.tar.gz`: runtime package.
- `releases/<version>/sha256.txt`: checksum file.
- `latest.json` and `install.sh`: version index and installer (self-hosted layout).
- `github-release/`: flat Release assets (runtime package, `latest.json`, `install.sh`) uploaded by the release workflow.

Upload the entire directory to the configured download base URL. The installer downloads the runtime package from that URL, verifies its SHA-256 against `latest.json`, requires Node.js ≥ 24, installs it to `~/.mcode/runtime` by default, and creates the `mcode` command in `~/.local/bin`. Override these directories with `MCODE_DIST_HOME` and `MCODE_DIST_BIN_DIR`, respectively; install offline with `MCODE_DIST_ARCHIVE=<path to tar.gz>` (optionally `MCODE_DIST_SHA256`).

Existing Lite users should switch to the new build command, environment variables, and installer. Installation does not remove old Lite directories or migrate/delete session data.

To test a packaged build locally, extract and run it directly without uploading or installing it:

```bash
mcode_version=$(node -p "require('./dist/mcode/latest.json').version")
mkdir -p dist/mcode/debug
tar -xzf "dist/mcode/releases/$mcode_version/mcode-$mcode_version.tar.gz" \
  -C dist/mcode/debug
# Start the TUI by default
node dist/mcode/debug/mcode/bin/mcode.mjs

# Start Web mode
node dist/mcode/debug/mcode/bin/mcode.mjs --web \
  --workspace "$PWD" --port 3030 --no-open

# Release smoke test (extracts outside the repo; checks TUI, Web, token and WebSocket)
node scripts/mcode-distribution-smoke.mjs "dist/mcode/releases/$mcode_version/mcode-$mcode_version.tar.gz"
```

Open the printed `http://127.0.0.1:3030/?token=...` URL to validate the complete flow, with one backend serving the Web pages and running the Agent. The port must be available; if `pnpm dev:web` is already running, choose another `--port`.

## Repository Structure

| Directory                                            | Responsibility                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `packages/desktop`                                   | Electron Main, Host, Renderer, and desktop packaging                                    |
| `packages/web`                                       | Web client                                                                              |
| `packages/server`                                    | HTTP / WebSocket services and remote connections                                        |
| `packages/mcode-server-cli`                          | Standalone server startup and process management                                        |
| `packages/ui`                                        | Shared React components, hooks, and Zustand state                                       |
| `packages/services`                                  | Business services and persistence                                                       |
| `packages/shared`, `packages/rpc`, `packages/client` | Shared protocols and types, RPC framework, and Agent client SDK                         |
| `packages/provider`, `packages/provider-node`        | Common provider capabilities and Node implementations                                   |
| `apps/mcode-cli`                                     | Agent CLI, TUI, runtime, and tools                                                      |
| `scripts`, `config`, `third-party`                   | Build and maintenance scripts, built-in configuration, and third-party notice materials |
| `deploy/linux`                                       | Headless Linux deployment: systemd unit and configuration templates                     |

## Project Notice

See [NOTICE.md](NOTICE.md) for feature and promotion scope, maintenance policy, execution and data risks, licensing, and third-party copyright information.
