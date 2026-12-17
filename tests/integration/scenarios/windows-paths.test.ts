/**
 * Windows path representation tests.
 *
 * Design: native drive form (C:\...) is the internal standard; input paths in
 * git-bash form (/c/...) are converted at the input boundary; matching compares
 * a canonical drive-preserving form (/c/...) case-insensitively on win32.
 *
 * Consequences pinned here:
 * - /c/... and C:\... are the SAME path (git-bash input bypass closed)
 * - /c/... and /d/... are DIFFERENT paths (no cross-drive conflation)
 * - case variants of the same path are the SAME path (case bypass closed)
 */
import { describe, it } from "node:test";
import assert from "node:assert";
import * as os from "node:os";
import { loadDefaultConfig } from "../../../src/config-loader.js";
import { checkRead, checkWrite } from "../../../src/path-permission.js";
import { checkBash } from "../../../src/index.js";
import type { PathContext } from "../../../src/path-utils.js";

const isWindows = os.platform() === "win32";

const home = os.homedir();
const cwd = process.cwd();
/** Convert a native win32 path to git-bash form: C:\Users\x -> /c/Users/x */
function toGitBash(p: string): string {
  return "/" + p[0].toLowerCase() + p.slice(2).replace(/\\/g, "/");
}

/** A drive letter different from the one holding the given path. */
function otherDrive(p: string): string {
  return p[0].toLowerCase() === "c" ? "D" : "C";
}

const ctx: PathContext = {
  cwd,
  home,
  tmpdir: os.tmpdir(),
  platform: "win32",
};

describe("windows path representations", { skip: !isWindows }, () => {
  const config = loadDefaultConfig();
  const cred = `${home}\\.aws\\credentials`;
  const gbCred = `${toGitBash(home)}/.aws/credentials`;

  describe("git-bash drive paths are the same as native paths", () => {
    it("should ask for credential read via /c/ path", () => {
      assert.strictEqual(checkRead(gbCred, config, ctx).action, "ask");
    });

    it("should ask for credential write via /c/ path (same as native)", () => {
      assert.strictEqual(checkWrite(gbCred, config, ctx).action,
        checkWrite(cred, config, ctx).action);
    });

    it("should allow writes inside CWD via /c/ path", () => {
      assert.strictEqual(checkWrite(`${toGitBash(cwd)}/new-file.txt`, config, ctx).action, "allow");
    });
  });

  describe("different drives are different paths", () => {
    it("should not extend CWD write-allow to a mirrored path on another drive", () => {
      const mirrored = `${otherDrive(cwd)}:` + cwd.slice(2) + "\\evil.txt";
      assert.strictEqual(checkWrite(mirrored, config, ctx).action, "deny");
    });

    it("should not extend home-ask to a mirrored path on another drive", () => {
      const mirrored = `${otherDrive(cred)}:` + cred.slice(2);
      assert.strictEqual(checkRead(mirrored, config, ctx).action, "allow");
    });
  });

  describe("case variants are the same path", () => {
    it("should ask for credential read via upper-cased path", () => {
      assert.strictEqual(checkRead(cred.toUpperCase(), config, ctx).action, "ask");
    });

    it("should ask for home write via lower-cased path", () => {
      const target = (home + "\\secret.txt").toLowerCase();
      assert.strictEqual(checkWrite(target, config, ctx).action, "ask");
    });
  });

  describe("bash cd tracking with git-bash paths", () => {
    it("should track cd into a /c/ home directory", () => {
      const result = checkBash(`cd ${toGitBash(home)} && rm secret.txt`, config);
      assert.strictEqual(result.action, "ask");
    });

    it("should track cd into a /c/ project directory (CWD-allow)", () => {
      const result = checkBash(`cd ${toGitBash(cwd)} && rm scratch-${Date.now()}.txt`, config);
      assert.strictEqual(result.action, "allow");
    });
  });
});
