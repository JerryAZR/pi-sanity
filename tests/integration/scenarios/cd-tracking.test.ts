import { describe, it } from "node:test";
import assert from "node:assert";
import { checkBash, loadDefaultConfig } from "../../../src/index.js";

/**
 * cd-tracking: the bash checker follows `cd` through compound commands so
 * relative paths are resolved where they will actually land, not against
 * the process CWD.
 *
 * Simplifications (by design):
 * - `||` and control-flow branches are followed sequentially (no state
 *   forking/union). The only unsound case is cd-into-restricted followed
 *   by a conditional cd-back-out, which is accepted as rare.
 * - Subshells, command/process substitutions, pipeline segments, background
 *   statements, and function definitions are isolated: their cd does not
 *   leak into following commands (real bash semantics). Brace groups flow.
 * - Untrackable cd (`cd -`, dynamic target) falls back to the process CWD
 *   (previous behavior). A later absolute cd re-anchors tracking.
 */
describe("cd tracking scenarios", () => {
  const config = loadDefaultConfig();

  describe("sequential cd", () => {
    it("should deny relative write after cd into restricted dir", () => {
      const result = checkBash("cd /etc && rm conf", config);
      assert.strictEqual(result.action, "deny");
    });

    it("should deny relative redirect after cd into restricted dir", () => {
      const result = checkBash("cd /etc && echo x > conf", config);
      assert.strictEqual(result.action, "deny");
    });

    it("should ask for relative write after cd into HOME", () => {
      const result = checkBash("cd ~ && rm scratch.txt", config);
      assert.strictEqual(result.action, "ask");
    });

    it("should resolve .. against the tracked cwd, not the process cwd", () => {
      const result = checkBash("cd /etc; cd ..; rm rootfile", config);
      assert.strictEqual(result.action, "deny");
    });

    it("should allow relative write after cd into allowed temp", () => {
      const result = checkBash("cd /tmp && echo hi > log.txt", config);
      assert.strictEqual(result.action, "allow");
    });

    it("should handle cd with explicit Windows path on win32", () => {
      if (process.platform !== "win32") return;
      const result = checkBash("cd C:/Windows && rm sysfile", config);
      assert.strictEqual(result.action, "deny");
    });
  });

  describe("scope isolation", () => {
    it("should apply cd inside a subshell to inner commands but not after", () => {
      const result = checkBash("(cd /etc && rm x); echo done > log.txt", config);
      // rm /etc/x is the strictest result: deny. log.txt resolves to CWD.
      assert.strictEqual(result.action, "deny");
    });

    it("should isolate coproc bodies: cd inside cannot leak out", () => {
      const result = checkBash("coproc { cd /etc && rm inner; }; rm outer.txt", config);
      // inner rm resolves under /etc (deny); outer.txt stays CWD-relative (allow)
      assert.strictEqual(result.action, "deny");
      assert.ok(result.reason?.includes("outside allowed"),
        "deny must come from the path check, not a parse error");
    });

    it("should not leak subshell cd to following relative writes", () => {
      const result = checkBash("(cd /etc); echo done > log.txt", config);
      assert.strictEqual(result.action, "allow");
    });

    it("should apply cd inside command substitutions to inner commands", () => {
      const result = checkBash("echo $(cd /etc && rm x) > log.txt", config);
      assert.strictEqual(result.action, "deny");
    });

    it("should flow cd through brace groups", () => {
      const result = checkBash("{ cd /etc; rm x; }", config);
      assert.strictEqual(result.action, "deny");
    });
  });

  describe("cd argument parsing", () => {
    it("should skip cd flags like -L when finding the target", () => {
      const result = checkBash("cd -L /etc && rm conf", config);
      assert.strictEqual(result.action, "deny");
    });

    it("should treat the argument after -- as the target", () => {
      const result = checkBash("cd -- /etc && rm conf", config);
      assert.strictEqual(result.action, "deny");
    });

    it("should treat flag-only cd as bare cd (HOME)", () => {
      const result = checkBash("cd -L; rm x.txt", config);
      assert.strictEqual(result.action, "ask");
    });

    it("should treat single-quoted cd targets literally (no env expansion)", () => {
      // bash does not expand $VAR inside single quotes: the target is a
      // literal directory named $PI_SANITY_CD_TEST_DIR, relative to CWD.
      process.env.PI_SANITY_CD_TEST_DIR = "/etc";
      try {
        const result = checkBash("cd '$PI_SANITY_CD_TEST_DIR'; rm x.txt", config);
        assert.strictEqual(result.action, "allow");
      } finally {
        delete process.env.PI_SANITY_CD_TEST_DIR;
      }
    });
  });

  describe("untrackable cd fallback", () => {
    it("should fall back to process CWD for dynamic cd targets", () => {
      const result = checkBash("cd $DIR && rm file.txt", config);
      assert.strictEqual(result.action, "allow");
    });

    it("should fall back to process CWD for cd -", () => {
      const result = checkBash("cd -; touch f.txt", config);
      assert.strictEqual(result.action, "allow");
    });

    it("should re-anchor tracking on a later absolute cd", () => {
      const result = checkBash("cd $DIR; cd /etc; rm conf", config);
      assert.strictEqual(result.action, "deny");
    });
  });
});
