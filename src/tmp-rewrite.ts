/**
 * POSIX /tmp path rewriting for Windows tool surfaces.
 *
 * On Windows, pi's bash tool runs commands through Git Bash (MSYS), which
 * transparently maps /tmp to the user's real temp directory (%TEMP%).
 * The file tools (read/write/edit) have no such mapping: Node resolves
 * "/tmp/foo" against the current drive, landing at "C:\tmp\foo" — drive-root
 * junk instead of temp.
 *
 * To keep both surfaces consistent (" /tmp always means temp"), the extension
 * rewrites POSIX-style /tmp paths in tool_call inputs to the real temp dir
 * BEFORE running permission checks. Bash input is never rewritten: the shell
 * performs its own (correct) translation, including inside WSL where /tmp is
 * the VM's own Linux temp directory — rewriting that across the VM boundary
 * would be wrong.
 */

import { posix, win32 } from "node:path";
import type { SanityConfig } from "./config-types.js";

/** Length of the POSIX temp prefix "/tmp". */
const TMP_PREFIX_LEN = 4;

/**
 * Rewrite a POSIX-style /tmp path to the Windows temp directory.
 *
 * Only applies on win32. Only exact "/tmp" or "/tmp/..." prefixes are
 * rewritten; lookalikes ("/tmpfoo", "C:/tmp/a", relative "tmp/a") are left
 * alone. Traversal that escapes /tmp ("/tmp/../etc/x") is detected via
 * POSIX normalization and returned UNCHANGED so the permission checker
 * evaluates (and denies) the original path.
 *
 * Pure function: takes platform and tmpdir as parameters so callers and
 * tests are host-independent. Output uses win32 joining regardless of host.
 */
export function rewritePosixTmpPath(
  inputPath: string,
  tmpdir: string,
  platform: string = process.platform,
): string {
  if (platform !== "win32") return inputPath;

  // Fast reject: not a POSIX-rooted /tmp candidate
  if (!inputPath.startsWith("/tmp")) return inputPath;
  // Boundary: "/tmp" or "/tmp/..." — not "/tmpfoo"
  if (inputPath.length > TMP_PREFIX_LEN && inputPath[TMP_PREFIX_LEN] !== "/") {
    return inputPath;
  }

  // Collapse ".", "..", "//" before matching so traversal cannot hide
  // inside the rewritten prefix.
  const collapsed = posix.normalize(inputPath);

  if (collapsed === "/tmp") {
    return win32.join(tmpdir);
  }
  if (collapsed.startsWith("/tmp/")) {
    return win32.join(tmpdir, collapsed.slice(TMP_PREFIX_LEN + 1));
  }

  // Normalization moved the path out of /tmp (e.g. "/tmp/../etc/x"):
  // no rewrite — let the permission check see the original path.
  return inputPath;
}

/**
 * Rewrite /tmp paths in a tool_call input, in place, before permission
 * checking. Path params are discovered from the configured tool rules,
 * so custom user-configured path params benefit too. Bash-check params
 * are never rewritten (the shell does its own translation).
 *
 * @returns true if the input was modified.
 */
export function rewriteToolPathParam(
  toolName: string,
  input: Record<string, unknown>,
  tmpdir: string,
  config: SanityConfig,
  platform: string = process.platform,
): boolean {
  if (platform !== "win32") return false;

  const checks = config.tools.rules.get(toolName);
  if (!checks) return false;

  let changed = false;
  for (const check of checks) {
    if (check.check === "bash") continue;

    const value = input[check.param];
    if (typeof value === "string") {
      const rewritten = rewritePosixTmpPath(value, tmpdir, platform);
      if (rewritten !== value) {
        input[check.param] = rewritten;
        changed = true;
      }
    } else if (Array.isArray(value)) {
      const rewritten = value.map((v) =>
        typeof v === "string" ? rewritePosixTmpPath(v, tmpdir, platform) : v,
      );
      if (rewritten.some((v, i) => v !== value[i])) {
        input[check.param] = rewritten;
        changed = true;
      }
    }
  }
  return changed;
}
