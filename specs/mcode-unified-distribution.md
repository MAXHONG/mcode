# Mcode unified Node distribution

## Product rules

- The Node distribution is named `mcode`, with executable `bin/mcode.mjs` and installed command `mcode`.
- `mcode` starts the existing terminal UI. All arguments except a leading `--web` are forwarded unchanged to the existing CLI (including `tui`, prompt, login, resume and internal protocol commands).
- `mcode --web` starts the existing local HTTP/WebSocket server with bundled Web assets and Agent. Existing Web flags remain available: `--workspace`, `--host`, `--port`, `--open`, `--no-open`, `--token`, `--no-token`.
- Only a leading `--web` selects Web mode; a prompt value containing `--web` must remain CLI input. CLI parsing, locale, permissions and sessions keep their existing owner.
- `mcode --help` includes the Web invocation plus existing CLI help; `mcode --web --help` describes Web flags. `mcode --version` reports the distribution version.
- Web keeps localhost binding and automatic port selection. Since 3.15.3 an access token is **always** generated (also on loopback); `--token` or `MCODE_WEB_TOKEN` fixes it, `--no-token` disables it (with a warning on non-loopback hosts). TUI inherits the real terminal in the same process; the launcher must not consume its stdin or print Web status.
- The launcher refuses to start on Node.js < 24 with an actionable message.
- The Web server accepts the token as `?token=` (which sets an `HttpOnly; SameSite=Strict` cookie), the cookie, or `Authorization: Bearer`, compared in constant time. Browser WebSocket upgrades whose `Origin` is neither the request host nor listed in `allowedOrigins` / `MCODE_SERVER_ALLOWED_ORIGINS` are rejected with 403, independent of token mode; clients that send no `Origin` (desktop remote connection, CLI) are unaffected.

## Ownership and boundaries

The release scripts own archive assembly and installation. They reuse the CLI's existing `collectSeaTuiAssets` build API for the TUI dependency closure, workspace export rewriting, dependency-version placement, native libraries and workers. This build API is not a new runtime service dependency. Root release scripts are outside the runtime module roots in `architecture-policy.yaml`; the referenced CLI module is legacy and has no module contract.

TUI assets are placed under `agent/node_modules`, preserving package-relative paths and keeping their dependency versions separate from server dependencies. The CLI's built `provider/` config and third-party notices accompany `agent/mcode.cjs`; its external Playwright runtime is also included. Assets for the existing six SEA targets are combined; duplicate paths must have identical hashes or packaging fails. Required missing assets fail the build, including with `--skip-build`.

The launcher imports the existing Agent CLI entry in the same process, setting `process.argv[1]` to that entry so self-spawned CLI workers continue to use the canonical Agent. It introduces no session state, persistence, queue, replay or lease owner. The existing Web server owns its Agent process; the launcher forwards shutdown and observes child exit/error.

```mermaid
sequenceDiagram
    participant User
    participant Launcher as mcode launcher
    participant CLI as Existing CLI / TUI
    participant Server as Existing Web server
    participant Agent as Agent app-server
    User->>Launcher: argv
    alt no leading --web
        Launcher->>CLI: import Agent entry with original arguments and terminal
        CLI->>CLI: existing runtime admission and persistence
    else leading --web
        Launcher->>Server: spawn with workspace, static root and Agent command
        Server->>Agent: existing app-server --stdio lifecycle
        User->>Launcher: shutdown
        Launcher->>Server: SIGTERM
    end
```

## Packaging and migration

- Build with `pnpm build:mcode`; output is `dist/mcode/releases/<version>/mcode-<version>.tar.gz`, plus checksum, `latest.json` and `install.sh` (self-hosted layout), and `dist/mcode/github-release/` with the same tarball, a flat `latest.json` and an `install.sh` that defaults to the Mcode website feed (`https://mcode.hjh.im/download/latest/`). The build compiles `@mcode/shared` (`tsc -b packages/shared`) before the CLI so the TUI runtime collector finds its `dist/`. On macOS the archive is written without extended attributes.
- Node remains required, at the version pinned in `mise.toml`. The archive includes TUI assets for macOS, Linux and Windows (arm64/x64); native functionality must be verified per platform rather than inferred from asset presence.
- The archive (and `pnpm build:lite`) ships one shared `node-pty` JS tree for every platform, so `@lydell/node-pty-*` prebuilds may only fill platforms the official `node-pty` package does not ship. They must never overwrite the official darwin/win32 prebuilds, because the platform packages are a different version (resize takes 5 arguments, the official JS passes 3). Linux has no official prebuild, so Linux terminal resize in this shared tree still pairs mismatched JS and native; this is a known limit until the shared `node-pty` version changes.
- Build download URL: `--base-url` overrides `MCODE_DIST_BASE_URL`; environment overrides `.env.local`, which overrides `.env`. When none is set the default is the Mcode website feed `https://mcode.hjh.im/download/latest/` (flat layout, same as GitHub Releases; the website also serves the self-hosted layout at `https://mcode.hjh.im/`). Installer `MCODE_DIST_BASE_URL` overrides its embedded default.
- Installer layout detection: a base URL containing `/releases/download/` or ending in `/releases/latest/download` uses flat assets (`<base>/<tarball>`); any other base uses `<base>/releases/<version>/<tarball>`.
- Installer integrity: the archive's SHA-256 must match `latest.json.sha256` (or `MCODE_DIST_SHA256` for `MCODE_DIST_ARCHIVE` offline installs); mismatches abort before anything is installed. The installer requires Node.js ≥ 24 and curl or wget.
- Installer `MCODE_DIST_HOME` overrides `~/.mcode/runtime`; `MCODE_DIST_BIN_DIR` overrides `~/.local/bin`; `MCODE_DIST_ARCHIVE` installs a local archive without network access. These release-only variables do not change CLI/session data directories. Installation writes the `mcode` launcher and preserves existing user data.
- The release workflow (`.github/workflows/release-desktop.yml`, job `build-cli`) builds the bundle on Linux, runs the distribution unit tests and the smoke test, and publishes `github-release/*` next to the desktop installers.
- `pnpm build:mcode` coexists with the existing `pnpm build:lite` (`scripts/build-mcode-lite.mjs`), which internal CI and release flows may still use; the two commands produce separate outputs (`dist/mcode` and `dist/mcode-lite`) and neither changes the other. Do not automatically delete old Lite installations. Retiring Lite requires confirming that no internal pipeline still depends on it.

## Self-update (`mcode update` and Linux Web `/api/web-update/*`)

Both upgrade paths install into the same layout (`<installDir>/releases/<version>` plus the `current` symlink; `installDir` is `MCODE_DIST_HOME` or `~/.mcode/runtime`) and must apply identical rules. The launcher side lives in `scripts/mcode-distribution/self-update.mjs` (shipped next to the launcher as `bin/self-update.mjs`); the server side lives in the managed module `packages/server/src/web-self-update` (`releaseManifest.ts` holds the pure rules). The launcher is a zero-dependency script and the server is bundled separately, so the rules are implemented twice (except the signature check, which both take from `packages/shared/src/update-signature`; the build writes it without types to `bin/update-signature.mjs`); `scripts/mcode-distribution.test.mjs` runs the same vectors against both implementations.

Manifest (`latest.json`) admission — a manifest that fails any rule is skipped (the next mirror is tried) and is never installed:

- `version` is strict SemVer `MAJOR.MINOR.PATCH[-PRERELEASE]` (no leading zeros, no build metadata, at most 64 characters).
- `tarball` is exactly `mcode-<version>.tar.gz` (so it can contain no `/`, `\` or `..`).
- `sha256` is required: 64 hexadecimal characters. `mcode update` no longer installs unverified archives.
- `signature` is required on official feeds (`mcode.hjh.im` and the official repository's GitHub Releases) once the client embeds public keys: an Ed25519 signature over `version`, `tarball` and `sha256`, checked by `packages/shared/src/update-signature`. A missing, malformed or untrusted signature rejects the manifest. While the embedded key list is empty, and for feeds set through `MCODE_DIST_BASE_URL`, no signature is required. See `docs/update-signing.md`.
- Version precedence follows SemVer 2.0.0 §11: a prerelease is lower than its release; prerelease identifiers compare left to right, numeric identifiers numerically, alphanumeric ones in ASCII order, numeric lower than alphanumeric, and a longer identifier list wins when all preceding identifiers are equal (`4.3.0-beta.1 < 4.3.0-rc.2 < 4.3.0-rc.10 < 4.3.0`). Only strictly greater versions are offered; the feed decides the channel.

Download and install:

1. The archive URL uses the installer's layout detection (flat for `/releases/download/`, `/releases/latest/download`, `/download/latest`; otherwise `<base>/releases/<version>/<tarball>`).
2. The response is streamed into a private temporary file (`mkdtemp`, mode 0600) while SHA-256 is computed. There is no total-duration limit; the download fails when no data arrives for 60 seconds (idle timeout) or when it exceeds 1 GiB. The checksum must match before anything is extracted.
3. The archive is extracted into a staging directory inside `releases/`; it must contain `mcode/bin/mcode.mjs` and `mcode/package.json` whose `version` equals the manifest version. The target `releases/<version>` must resolve to a direct child of `releases/`. The `current` symlink is switched atomically (temporary link + rename).
4. After a successful switch old releases are pruned: the new version, the previous `current` target, the runtime root of the running process and the Web supervisor's root (`MCODE_WEB_SUPERVISOR_ROOT`) are kept; every other directory in `releases/` whose name is a strict SemVer version is deleted. Other entries (staging directories, files, symlinks) are left alone. Prune failures are logged and do not fail the upgrade.

Web apply errors: `/api/web-update/apply` starts the download in the background. A failure returns the state to `update-available` and records `error: { message, version, at }`, which `/api/web-update/status` returns next to `currentVersion` and `state`. The Web platform's `downloadUpdate()` resolves when the state reaches `update-downloaded` and rejects with that message otherwise; the update dialog shows it as a toast (`update.toast.downloadFailed`).

Restart ownership (Web mode):

- The launcher that started `mcode --web` is the only supervisor and keeps a single `currentChild` reference. Initially the child is its own server.
- `/api/web-update/restart` makes the server exit with code 75. The supervisor then spawns `<installDir>/current/bin/mcode.mjs --web --host … --port … --workspace … --no-open` as the new `currentChild` with `MCODE_WEB_SUPERVISED=1`, `MCODE_WEB_SUPERVISOR_ROOT=<supervisor root>` and the access token in `MCODE_WEB_TOKEN` (never on the command line; `--no-token` is forwarded as a flag). Its stdout/stderr are forwarded.
- A supervised launcher never restarts by itself: when its server exits with 75 it exits with 75, and the supervisor replaces it. The process tree therefore stays supervisor → launcher → server after any number of upgrades.
- SIGINT, SIGTERM and Ctrl+C on the supervisor are forwarded as SIGTERM to `currentChild`; the supervisor exits 0 once that child exits and sends SIGKILL after 6 seconds. A supervised launcher uses 4 seconds for its server, so it can still clean up before the supervisor's deadline, and it also shuts down when its stdin pipe from the supervisor closes.
- If the new launcher entry is missing, the supervisor logs an error and restarts its own server instead of leaving the port closed.
- Compatibility: a launcher released before this rule (≤ 4.2.0) still nests the new launcher once and passes `--token`; that new launcher then supervises later restarts with the rules above.

```mermaid
sequenceDiagram
    participant User
    participant Sup as Supervisor launcher (original)
    participant Old as Server (old version)
    participant New as Launcher (current, supervised)
    participant NewSrv as Server (new version)
    User->>Old: POST /api/web-update/apply (download, verify, switch current, prune)
    User->>Old: POST /api/web-update/restart
    Old-->>Sup: exit 75
    Sup->>New: spawn current/bin/mcode.mjs --web (MCODE_WEB_SUPERVISED=1, MCODE_WEB_TOKEN)
    New->>NewSrv: spawn server (same host/port/workspace/token)
    Note over Sup,New: next upgrade: NewSrv exits 75 → New exits 75 → Sup spawns the next launcher
    User->>Sup: Ctrl+C / SIGTERM
    Sup->>New: SIGTERM
    New->>NewSrv: SIGTERM
    NewSrv-->>New: exit
    New-->>Sup: exit 0
```

## Acceptance and validation

1. Launcher process tests prove default CLI routing, unchanged CLI arguments, help/version, exit-code propagation and no Web startup in TUI mode.
2. Web process tests prove leading flag routing, workspace/static-root/Agent configuration, invalid arguments, help and shutdown behavior without requiring a model or network service.
3. Installer test uses a local fixture archive to prove the installed command is `mcode` and defaults to CLI while forwarding `--web`.
4. Build a real release, extract outside the repository, unset workspace module fallbacks, import its TUI/native runtime and interact with it through a pseudo-terminal. Verify first render and clean keyboard exit without sending a model prompt.
5. Start the same extracted release with `--web`; verify the printed token, that `/api/server-info` is 401 without it and returns the workspace with it, HTML, an authenticated WebSocket connection, a 403 for a cross-site `Origin`, then stop it. Over the browser's `/ws` RPC, also prove the project service treats this machine as local (a task without a project, folder browsing, a multi-root project, `hostId: "local"`), and that after a restart data written by the 4.0.1–4.3.0 Web owner (`remote:server:<hostname>`) is moved to `local` while Source Server Core and desktop shadow rows are untouched. HOME is isolated as well, because `setting.json` ignores `MCODE_DATA_BASE_DIR`.
6. Run root typecheck, lint and architecture checks. Report actual platform and any unexecuted cross-platform or model-call paths.
7. Self-update tests (`scripts/mcode-distribution.test.mjs`) prove manifest admission and SemVer precedence for both the launcher and the server implementation, that `mcode update` refuses manifests without `sha256` or with unsafe `version`/`tarball`, installs a verified archive from a local HTTP feed, switches `current` and prunes old releases, and that a server exiting with 75 is replaced inside the same supervisor (token passed through the environment, process depth bounded) and terminated when the supervisor receives SIGTERM.

## Recorded validation (2026-09-20, open-source branch)

- `node --test scripts/mcode-distribution.test.mjs`: 5 process/installer tests passed.
- `pnpm build:mcode --base-url https://downloads.example.com/mcode/`: complete CLI, server and Web build passed. Final assembly was repeated with `--skip-build` after adding the CLI sidecar config.
- `node scripts/mcode-distribution-smoke.mjs dist/mcode/releases/3.14.0/mcode-3.14.0.tar.gz`: passed on macOS arm64, Node 24.14.0, outside the repository with an isolated data directory. Covers native TUI import, initialized screen, keyboard exit, Web HTML, server-info, workspace, WebSocket and shutdown. Exit code 0; no model prompt sent.
- Root `pnpm typecheck`, `pnpm lint` and `pnpm architecture:check --changed` passed; lint retains existing repository warnings.
- Cross-platform assets were collected, but Linux, Windows and macOS x64 execution were not tested. WebSocket connectivity is checked; an authenticated model conversation and browser GUI E2E are outside this packaging smoke test.
- Third-party notice freshness check passed after regenerating the root package manifest hash; the repository still reports 14 pre-existing material-review items, so this is not a strict release-compliance approval.

## Recorded validation (2026-09-24, closed repository `closed/infra-absorb`)

- `node --test scripts/mcode-distribution.test.mjs`: 5 process/installer tests passed.
- `pnpm build:mcode --base-url http://downloads.example.invalid/mcode/`: CLI, server and Web builds passed; assembly first failed because `@mcode/shared` has no build script and its `dist/` only exists after root `pnpm typecheck` (`tsc -b` emit). After `pnpm typecheck`, assembly with `--skip-build` passed. Running `pnpm typecheck` after the server build overwrites `packages/server/dist/entry-http.js` with the unbundled `tsc` output, so rebuild the server before assembling.
- The server HTTP bundle inlined `yauzl` and crashed on load (`Dynamic require of "fs" is not supported`); `yauzl` is now external and declared by `@mcode/server`, and both this distribution and `build:lite` copy it.
- `node scripts/mcode-distribution-smoke.mjs dist/mcode/releases/3.14.3/mcode-3.14.3.tar.gz`: passed on macOS arm64, Node 24.14.0 (native TUI import, initialized render, keyboard exit, Web HTML, server-info, workspace, WebSocket, shutdown). The TUI readiness check now strips terminal control sequences because the renderer interleaves them between characters.
- Linux, Windows and macOS x64 execution were not tested.
