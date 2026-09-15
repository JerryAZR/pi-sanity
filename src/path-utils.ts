/**
 * Path preprocessing utilities
 * Expands tildes, variables, and normalizes paths
 * No checking logic - pure preprocessing only
 */

import { posix, win32 } from "node:path";

export interface PathContext {
  cwd: string;
  home: string;
  repo?: string;
  tmpdir: string;
  /** Target platform for win32-specific handling (default: process.platform) */
  platform?: NodeJS.Platform;
}

export interface PreprocessOptions {
  /** Expand ~ to home directory (default: true) */
  expandTilde?: boolean;
  /** Expand {{VAR}} syntax (default: true for config, false for runtime) */
  expandBraces?: boolean;
  /** Expand $ENV_VAR syntax (default: true) */
  expandEnvVars?: boolean;
  /** Resolve relative paths to absolute (default: true) */
  resolveRelative?: boolean;
  /** Normalize path separators (default: "forward" for cross-platform) */
  separator?: "native" | "forward";
  /** Canonicalize drive letters to /x/ form for matching (default: true).
   * Consumers that need native paths (e.g. cwd tracking) pass false. */
  canonicalize?: boolean;
}

/** Default options for config pattern preprocessing */
const CONFIG_DEFAULTS: PreprocessOptions = {
  expandTilde: true,
  expandBraces: true,
  expandEnvVars: true,
  resolveRelative: true,
  separator: "forward",
};

/** Default options for runtime path preprocessing */
const RUNTIME_DEFAULTS: PreprocessOptions = {
  expandTilde: true,
  expandBraces: false,
  expandEnvVars: true,
  resolveRelative: true,
  separator: "forward",
};

/**
 * Regex to match ~ at end-of-string OR followed by path separator
 * Matches: "~", "~/...", "~\..."
 * Does NOT match: "~user", "abc~def"
 */
const TILDE_REGEX = /^~(?=$|[/\\])/;

/**
 * Expand ~ to home directory
 * Handles: "~", "~/file", "~\file"
 */
export function expandTilde(input: string, homeDir: string): string {
  return input.replace(TILDE_REGEX, homeDir);
}

/**
 * Expand {{VAR}} syntax: {{HOME}}, {{CWD}}, {{REPO}}, {{TMPDIR}}
 */
export function expandBraces(input: string, context: PathContext): string {
  return input
    .replace(/\{\{HOME\}\}/g, context.home)
    .replace(/\{\{CWD\}\}/g, context.cwd)
    .replace(/\{\{REPO\}\}/g, context.repo ?? context.cwd)
    .replace(/\{\{TMPDIR\}\}/g, context.tmpdir);
}

/**
 * Expand $ENV_VAR syntax
 */
export function expandEnvVars(input: string): string {
  return input.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_match, varName) => {
    return process.env[varName] ?? `$${varName}`;
  });
}

/**
 * Normalize path separators to forward slashes for cross-platform compatibility.
 * picomatch treats backslashes as escape characters, so we need forward slashes.
 */
export function normalizeSeparators(input: string): string {
  // Replace all backslashes with forward slashes
  return input.replace(/\\/g, "/");
}

/** Native win32 drive prefix: "C:" at the start of a path (capture: letter). */
export const DRIVE_PREFIX_RE = /^([a-zA-Z]):/;

/** Native absolute win32 drive path: "C:/..." or "C:\...". */
export const DRIVE_ABS_RE = /^[a-zA-Z]:[\\/]/;

/** Bare win32 drive root after separator normalization: "C:/". */
export const DRIVE_ROOT_RE = /^[a-zA-Z]:\/$/;

/**
 * Git-bash drive path pattern: /c/... or /c (single letter + slash or end).
 * Deliberately does not match /tmp/... or other multi-char segments.
 */
const GIT_BASH_DRIVE_RE = /^\/([a-zA-Z])(\/|$)/;

/**
 * Convert a git-bash drive path to native win32 form: /c/Users -> C:/Users.
 * Pure string transform; callers gate on platform === "win32".
 */
export function convertGitBashDrivePath(input: string): string {
  return input.replace(GIT_BASH_DRIVE_RE, (_m, drive: string) => `${drive.toUpperCase()}:/`);
}

/**
 * Canonicalize a native win32 drive prefix to /x/ form for matching.
 * C:/path -> /c/path; C: -> /c. Idempotent; leaves /x/..., POSIX, and UNC
 * paths untouched. Unlike simple drive stripping, distinct drives stay
 * distinct (/c/file != /d/file).
 */
export function canonicalizeDrive(input: string): string {
  return input.replace(DRIVE_PREFIX_RE, (_m, drive: string) => `/${drive.toLowerCase()}`);
}

/**
 * Unified path preprocessing function.
 * 
 * Handles both config patterns and runtime paths with appropriate defaults.
 * Use preprocessConfigPattern() or preprocessRuntimePath() for convenience.
 */
export function preprocessPath(
  input: string,
  context: PathContext,
  options: PreprocessOptions = {},
): string {
  const opts = { ...RUNTIME_DEFAULTS, ...options };
  const platform = context.platform ?? process.platform;
  let result = input;

  // Step 0: Convert git-bash drive input (/c/...) to native form (win32 only).
  // This is the input boundary: /c/... and C:\... denote the same path.
  if (platform === "win32") {
    result = convertGitBashDrivePath(result);
  }

  // Step 1: Expand tilde
  if (opts.expandTilde) {
    result = expandTilde(result, context.home);
  }

  // Step 2: Expand {{VAR}} syntax
  if (opts.expandBraces) {
    result = expandBraces(result, context);
  }

  // Step 3: Expand $ENV_VAR syntax
  if (opts.expandEnvVars) {
    result = expandEnvVars(result);
  }

  // Steps 4-5: Resolve and normalize with form-appropriate semantics.
  // Drive-letter and UNC paths use the platform's rules. Root-relative POSIX
  // paths (/etc, /tmp) stay drive-less: on win32 they are MSYS/Git-Bash
  // mounts, NOT C:\-rooted, so drive-anchoring them would be wrong. Relative
  // paths resolve against the cwd using the cwd's own semantics.
  const isPosixForm = (p: string): boolean => p.startsWith("/") && !p.startsWith("//");
  const posixForm = isPosixForm(result) || (!DRIVE_PREFIX_RE.test(result) && isPosixForm(context.cwd));
  const impl = posixForm || platform !== "win32" ? posix : win32;
  const absolute = posixForm ? result.startsWith("/") : impl.isAbsolute(result);
  if (opts.resolveRelative && !absolute) {
    result = impl.resolve(context.cwd, result);
  }
  result = impl.normalize(result);

  // Step 6: Normalize separators (forward slashes for cross-platform)
  if (opts.separator === "forward") {
    result = normalizeSeparators(result);
  }

  // Step 7: Canonicalize win32 drive letters for matching.
  // C:/path becomes /c/path; a bare drive root (C: or C:/) becomes /c.
  // Distinct drives stay distinct (/c/file != /d/file).
  if (opts.canonicalize !== false) {
    result = canonicalizeDrive(result);
  }

  // Step 8: Strip trailing slashes (except for root "/" and win32 drive
  // roots like "C:/", which must keep their slash: a bare "C:" is a
  // drive-RELATIVE path and would mis-resolve against the process cwd)
  if (result.length > 1 && result.endsWith("/") && !DRIVE_ROOT_RE.test(result)) {
    result = result.slice(0, -1);
  }

  return result;
}

/**
 * Preprocess a config pattern for glob matching.
 * Expands all variables and normalizes to forward slashes.
 * 
 * Example: "{{HOME}}/**" -> "/home/user/**"
 * Note: patterns starting with slash-star-star match anywhere
 */
export function preprocessConfigPattern(
  pattern: string,
  context: PathContext,
): string {
  // Patterns starting with /** should match anywhere (absolute glob)
  // Patterns starting with ** (no leading slash) are relative and resolve to CWD
  if (pattern.startsWith("/**")) {
    return preprocessPath(pattern, context, { ...CONFIG_DEFAULTS, resolveRelative: false });
  }
  return preprocessPath(pattern, context, CONFIG_DEFAULTS);
}

/**
 * Preprocess a runtime file path for checking.
 * Expands tilde and env vars, resolves to absolute, normalizes to forward slashes.
 * 
 * Example: "~/.bashrc" -> "/home/user/.bashrc"
 * Example: "$HOME/.bashrc" -> "/home/user/.bashrc"
 * Example: "file.txt" -> "/project/file.txt"
 */
export function preprocessRuntimePath(
  filePath: string,
  context: PathContext,
): string {
  return preprocessPath(filePath, context, RUNTIME_DEFAULTS);
}

/**
 * @deprecated Use preprocessRuntimePath() instead
 */
export function normalizeFilePath(filePath: string, context: PathContext): string {
  return preprocessRuntimePath(filePath, context);
}

/**
 * @deprecated Use preprocessConfigPattern() instead
 */
export function preprocessPath_legacy(
  pattern: string,
  context: PathContext,
): string {
  return preprocessConfigPattern(pattern, context);
}

/**
 * Check if a string contains characters that make it impossible to be a valid path.
 * 
 * DISABLED: Currently always returns false to avoid rejecting valid paths.
 * This function was rejecting valid glob patterns like *.txt and paths with
 * special characters like file#1, causing security bypasses.
 * 
 * TODO: Re-implement with proper path validation if needed, ensuring glob
 * patterns and special characters in paths are handled correctly.
 */
export function clearlyNotAPath(str: string): boolean {
  // DISABLED: Always return false to ensure all paths are checked
  // This prevents security bypasses from valid paths being skipped
  return false;
}
