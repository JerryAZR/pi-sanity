# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.3] - 2026-12-15

### Fixed
- **File-descriptor duplication redirects no longer trigger write checks.** `>&` redirects were treated as output writes to the target name, so `pi --version 2>&1` was checked as a write to path `1` (and asked for confirmation once a tracked `cd` resolved it under `$HOME`). Numeric and `-` targets are fd duplication/close, not paths; `>& file` is still checked as an output write.
- **Windows drive-path test failed on Linux CI.** `rm "C:/Windows/system32/config"` is a literal relative path on POSIX; the case is now win32-only.

### Changed
- **Lockfile resolves `unbash` from registry.npmjs.org** (was registry.npmmirror.com), so npm >= 11.6 no longer refuses `npm ci` with EALLOWREMOTE during release.

## [0.6.1] - 2026-09-15

### Fixed
- **Git-bash drive paths were not recognized on Windows.** `read /c/Users/.../.aws/credentials` was allowed because `/c/...` didn't resolve to a drive path (pi core's tools convert it and would read the real file). `/x/...` input is now converted to native `X:/...` at the input boundary (win32 only) — for tool paths, bash args, redirects, and `cd` targets.
- **Case variants didn't match on Windows.** `C:\USERS\JERRY\...` failed to match `C:\Users\Jerry\...` patterns. Matching is now case-insensitive on win32.
- **Drive-letter stripping conflated drives.** Allow rules leaked to mirrored paths on other drives (`D:\<same-subpath>` inherited C:\'s CWD write-allow). Matching now uses a canonical drive-preserving form (`C:\x` → `/c/x`), so `/c/file` ≠ `/d/file`.
- **`cd` into a drive root could mis-resolve later relative paths** against the process CWD (bare `C:` drive-relative artifact). Drive roots keep their slash in native form.
- **`cd /tmp`-style targets were drive-anchored to `C:\tmp`.** POSIX-rooted paths (`/etc`, `/tmp`) are MSYS/Git-Bash mounts on Windows, not `C:\`-rooted; they now stay drive-less everywhere (tracked cwd, args, patterns), which also means `C:\tmp` is correctly no longer treated as a temp dir.
- **`cd` targets were env-expanded even when single-quoted.** `cd '$DIR'` tracked `$DIR`'s runtime value; bash treats it as a literal directory name. Static targets are no longer env-expanded (unquoted `cd $DIR` was already untrackable).

### Changed
- **Internal path model documented and enforced:** native drive form is the standard representation; the canonical `/x/` form exists only at the match boundary, and exactly one function (`preprocessPath`) converts input paths in all sites. `stripDriveLetter` → `canonicalizeDrive`; `preprocessPath` gains a `canonicalize` option (the bash walker keeps tracked cwd native); `PathContext` gains an optional `platform` field, which now also selects the `win32`/`posix` path implementation so win32 behavior is testable on any host.

## [0.6.0] - 2026-09-12

### Added
- **`cd` tracking in bash analysis.** Compound commands now resolve relative paths against the working directory that will actually be in effect, not the process CWD. `cd /etc && rm conf` is correctly denied. Sequences (`&&`, `||`, `;`) and control-flow branches are followed sequentially (a cd affects everything after it, even if a branch might not run); subshells `( )`, command/process substitutions, pipeline segments, background jobs, function definitions, and `coproc` bodies are isolated so their cd never leaks out (real bash semantics). Untrackable targets (`cd -`, `cd $VAR`) fall back to the previous CWD-based behavior; a later absolute `cd` re-anchors tracking. `cd` flags (`-L`/`-P`/`-e`), bare `cd` (home), and `--` are handled.
- **POSIX `/tmp` treated as temp on all platforms.** `{{TMPDIR}}/**` allow now also covers literal `/tmp/**`: pi's bash tool runs Git Bash on Windows, which maps `/tmp` to `%TEMP%`, and `/tmp` is a real temp dir on Linux/macOS (including WSL, where it correctly stays un-rewritten).
- **Windows: `/tmp` path rewriting for file tools.** `read`/`write`/`edit` inputs rewrite POSIX-style `/tmp/...` to the real temp dir before checking (in-place tool-call mutation), mirroring Git Bash semantics — so an agent that writes `/tmp/foo` via bash and reads it back via the read tool finds the same file. Bash input is never rewritten. Traversal (`/tmp/../etc/x`) never rewrites.
- **`git push --force-with-lease` now asks** for confirmation, like `--force` and `-f`.

### Fixed
- **Security: quoted paths bypassed path checks.** `rm "/etc/passwd"` was treated as a CWD-relative path and allowed. The walker now reconstructs each word's value with real bash quoting semantics (quotes are syntax, not content), including inner splicing (`pre"fix"post` → `prefixpost`). Applies to command names, arguments, and redirect targets; quoted flags (`git push "--force"`) now match rules too.
- **Security: bare redirects were never path-checked.** `> /etc/passwd` (redirect with no command) produced no checkable command and was allowed. Nameless commands carrying redirects are now extracted and checked.
- **Duplicate reasons in aggregated messages.** Multiple paths failing with the same reason no longer repeat it N times (`Writing outside allowed locations...; Writing outside allowed locations...` → shown once).
- **Drive-root normalization.** `cd /` followed by relative paths no longer degrades to a Windows drive-relative path; bare drive roots (`C:/`, `C:\`) normalize to `/`.

### Changed
- **unbash upgraded 2.2.0 → 4.0.11** (parser fixes, ANSI-C quoting, source maps). API changes are additive; walker output verified byte-identical on a regression corpus. Type imports now use the package root instead of a `node_modules` relative path.
- Test suite grew to 464 tests; line coverage 93% (bash-walker 86%).

## [0.5.0] - 2026-07-21

### Added
- **Config-driven tool rules (`[tools]` section).** Tool interception is no longer hardcoded to `read`/`write`/`edit`/`bash`. A new `[tools]` config section maps Pi tool names to parameter checks (`read`/`write`/`bash`), so custom tools that touch files can be covered by config. Exact tool-name matching via a map; later rules overwrite earlier ones (last-match-wins). Multi-parameter and array-valued parameters aggregate strictest-wins. The built-in defaults for `read`/`write`/`edit`/`bash` are now explicit config entries, fully visible in the default config.
- **`Block with reason…`** opens a free-text input where the user can type a custom rejection message, sent to the agent verbatim as the block reason. Esc or empty submit falls back to the default `"… (blocked by user)"` reason - the operation stays blocked either way. No timeout on the input (it's opt-in; a user who walked away won't choose it).

### Changed
- **Confirmation dialog simplified to 3 options:** `Allow`, `Block - agent continues its turn`, and `Block with reason…`. The previous `Block & stop - I'll explain in chat` option is removed.
- **Action aggregation extracted to `src/action-utils.ts`.** `stricterAction` and `aggregateResults` are now shared by `checker-bash.ts`, `pre-check.ts`, and the new `tool-checker.ts`, removing triplicated logic.
- **Ask-dialog action details are generated generically** from the matched tool rule instead of a hardcoded per-tool switch.

### Fixed
- **`validate.js` converted to ESM.** The config validation script used CommonJS `require()`, which failed at runtime because `package.json` declares `"type": "module"`. Converted to static ESM imports.

## [0.4.2] - 2026-05-22

### Fixed
- Don't reject read/write/edit/bash when required fields are missing; return undefined so the framework handles input validation.

## [0.4.1] - 2026-05-22

### Fixed
- Added missing `skills` entry to `package.json` `pi` manifest so the `sanity-config` skill is discoverable by pi after installation.
- Replaced `.npmignore` with a `"files"` whitelist in `package.json` to prevent dev docs and test artifacts from being included in the published npm package.

## [0.4.0] - 2026-05-20

### Breaking Changes
- **Config format redesigned** from `[commands.NAME]` tables to `[[commands.rules]]` arrays. The old format is no longer supported; configs using `[commands.cp]`, `[commands.rm]`, etc. will be ignored with a warning. Migration guide: use `names = ["cp", "rm"]` in a `[[commands.rules]]` block.
- **`permissions.delete` removed.** Deletion is now checked against `permissions.write` (deleting a file modifies its parent directory). Remove any `[permissions.delete]` sections from your config.

### Added
- **`/skill:sanity-config` skill** for LLM-assisted config management. Type `/skill:sanity-config` followed by any natural language request to add rules, change permissions, or adjust safety policies. Includes a cheatsheet, full spec reference, and built-in defaults table.
- **`--option=value` support.** Long options with equals separators (e.g. `cp --target-directory=/foo src dest`) are now correctly extracted and checked against permissions.
- **`--` end-of-options marker.** Everything after `--` is treated as positional (e.g. `rm -- -f file.txt` correctly handles `-f` as a filename).
- **New default rules:**
  - `sed -i`: checks file positionals as write paths. Allows in-place edits in CWD, denies system paths.
  - `git clean -f` / `--force`: asks before removing untracked files. `git clean` without flags remains allowed.
- **`names = [""]` catch-all** to discard inherited rules. Place at the beginning of a rules list to clear all previous rules and set a new default action.

### Changed
- **Command rules use prefix matching.** `names = ["git push"]` matches `git push origin main` but not `github`.
- **`action` is optional** per rule. Rules with only `positionals`, `flags`, or `options` no longer need `action = "allow"`.
- **Flags format changed** from inline table to array: `flags = [{ flag = "-f", action = "ask" }]`.
- **Permission values are arrays:** `["read"]`, `["write"]`, `["read", "write"]`.
- **Dependency updated:** `@mariozechner/pi-coding-agent` → `@earendil-works/pi-coding-agent`.

### Fixed
- `README` no longer references `permissions.delete`. `CONFIG.md` link updated (moved to `skills/sanity-config/references/`).
## [0.3.0] - 2026-04-28

### Added
- **3-way confirmation dialog for "ask" actions.** Instead of a binary `ui.confirm()` (Allow / Cancel), the extension now uses `ui.select()` with three options:
  - **"Allow"** — proceed with the operation
  - **"Block — agent continues its turn"** — block the operation but keep the agent turn running. The agent receives the rejection reason and decides what to do next
  - **"Block & stop — I'll explain in chat"** — block the operation and return a reason that instructs the agent to stop and wait for user instructions. No `ctx.abort()` is used; the agent sees the instruction and stops gracefully. This avoids the error-looking "Operation aborted" message that `ctx.abort()` produces
- `ask_timeout` config support with tests:
  - `mergeConfigs` preserves or overrides `ask_timeout` correctly
  - `ConfigManager` loads `ask_timeout` from project config
  - Extension passes `timeout` option to `ui.select`
- Tests for the 3-way select dialog covering all choices plus dismissed dialog behavior

### Changed
- Reorganized test suite into `tests/unit` and `tests/integration`. Main CI suite runs only the new structure.
- CI workflow now shows failed tests prominently in GitHub step summary.
- Removed `tests-deprecated/` directory and related npm scripts (`test:deprecated`, `test:all`). Old tests served their purpose during the refactor and are no longer needed.

### Fixed
- `ask_timeout` from config (`sanity.toml`) was ignored; extension always used hard-coded 30s. Now reads `config.ask_timeout` with fallback to 30. Added `ask_timeout = 30` to built-in default config.
- Windows drive letter stripping test was running (and failing) on Linux runners. Now skipped on non-Windows platforms.
- `run-tests.js` updated to recursively find tests in subdirectories.

## [0.2.2] - 2026-04-18

### Changed
- Config warnings (invalid TOML, malformed overrides) now display via `ctx.ui.setWidget()` with `theme.fg("warning")` styling and horizontal-rule separators, instead of `notify()`. This makes them persistent and visible across all hooks (`session_start`, `tool_result`, `tool_call`).
- Unified `refreshConfig()` helper: all three hooks use the same load→drain→display flow.
- Removed `notify()` call for hard-deny actions; block reason is returned in the tool result instead.

### Fixed
- Removed stale compiled test files (`dist/tests/*.test.js`) from before the test-directory restructure that were causing phantom test failures in `npm run test:all`.

## [0.2.1] - 2026-04-17

### Changed
- Config warnings (invalid TOML, malformed overrides) are now piped to `ctx.ui.notify()` instead of `console.warn`. Core library accepts an optional `WarningSink` callback; `ConfigManager.drainWarnings()` lets the integration layer surface issues via pi UI at the right moment.

## [0.2.0] - 2026-04-17

### Changed
- **Read rules are now targeted instead of blanket.** Previously all hidden files in `~` (`{{HOME}}/.*`) triggered "ask". Now only known credential locations trigger confirmation: `~/.ssh/*`, `~/.aws/**`, `~/.config/gcloud/**`, `~/.azure/**`, `~/.netrc`, `~/.pgpass`, `~/.my.cnf`, `~/.npmrc`, `~/.pypirc`, `~/.git-credentials`, `~/.docker/config.json`, `~/.kube/config`. Public SSH keys (`~/.ssh/*.pub`) remain explicitly allowed. This means dev caches like `~/.cargo`, `~/.npm`, `~/.config` no longer trigger false positives.
- Switched glob matching from custom logic to `picomatch` for standard, well-tested pattern behavior.
- Preprocess patterns at config load time (expand `{{HOME}}`, `{{CWD}}`, etc.) so `matchesGlob()` is a thin wrapper around `picomatch.isMatch()`.
- Reorganized test suite into `tests/unit` and `tests/integration` with a clear separation of concerns.

### Added
- `ConfigManager` with lazy mtime-based config reload. Tracks `~/.pi/agent/sanity.toml` and `.pi/sanity.toml`; reloads automatically on the next tool call when files change. Handles create, modify, delete.
- Graceful handling of malformed config files:
  - Invalid TOML syntax → skipped with `[pi-sanity] Failed to load config from {path}: {message}` warning; extension continues with remaining configs.
  - Malformed overrides (missing `path`, non-array `path`, missing/invalid `action`) → skipped individually with descriptive warnings.
  - Reload failure → falls back to embedded defaults, never crashes.

### Fixed
- Removed redundant `**/node_modules/**` allow rule; node_modules paths were never in the blacklist to begin with.
- Removed pointless unit tests that were testing Node.js's built-in `path.matchesGlob` instead of our code.

## [0.1.2] - 2026-04-12

### Fixed
- Fixed project-level config (`.pi/sanity.toml`) not being loaded. `loadConfig()` was called without `projectDir`, causing the project config lookup to be skipped entirely.

### Documentation
- Added architecture notes explaining compiled entry point vs pi-style source loading
- Clarified hot-reload behavior for user and project configs in README

## [0.1.1] - 2026-04-12

### Fixed
- Allow special device files (`/dev/null`, `/dev/stdout`, `/dev/stderr`) in write operations to prevent false positives on common redirection patterns like `2>/dev/null`

## [0.1.0] - 2026-04-12

### Added
- Initial release of Pi-Sanity
- Path-based permission system (read, write, delete) with configurable rules
- Bash command validation with AST parsing
- Confirmation dialogs for "ask" actions with 30-second timeout
- Support for glob patterns and variable expansion (`{{HOME}}`, `{{CWD}}`, etc.)
- Command-specific rules with flags, options, and positional arguments
- Environment pre-checks for conditional rules
- 350+ test cases covering core functionality
- Comprehensive documentation (README, CONFIG.md, LIMITATIONS.md)

[Unreleased]: https://github.com/JerryAZR/pi-sanity/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/JerryAZR/pi-sanity/compare/v0.4.2...v0.5.0
[0.4.2]: https://github.com/JerryAZR/pi-sanity/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/JerryAZR/pi-sanity/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/JerryAZR/pi-sanity/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/JerryAZR/pi-sanity/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/JerryAZR/pi-sanity/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/JerryAZR/pi-sanity/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/JerryAZR/pi-sanity/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/JerryAZR/pi-sanity/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/JerryAZR/pi-sanity/releases/tag/v0.1.1
