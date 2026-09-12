import { describe, it } from "node:test";
import assert from "node:assert";
import * as os from "os";
import { checkBash, loadDefaultConfig } from "../../../src/index.js";

describe("git protection scenarios", () => {
  const config = loadDefaultConfig();

  it("should ask for writing to .git/config", () => {
    const result = checkBash("echo 'evil' > .git/config", config);
    assert.strictEqual(result.action, "ask");
  });

  it("should ask for writing to .git/HEAD", () => {
    const result = checkBash("cp file.txt .git/HEAD", config);
    assert.strictEqual(result.action, "ask");
  });

  it("should allow writing to normal files", () => {
    const result = checkBash("echo 'hello' > file.txt", config);
    assert.strictEqual(result.action, "allow");
  });

  it("should ask for submodule .git directories", () => {
    const result = checkBash("echo 'evil' > libs/submodule/.git/config", config);
    assert.strictEqual(result.action, "ask");
  });

  it("should ask for nested .git directories", () => {
    const result = checkBash("cp file.txt vendor/lib/.git/HEAD", config);
    assert.strictEqual(result.action, "ask");
  });

  describe("force push protection", () => {
    it("should ask for git push --force", () => {
      const result = checkBash("git push --force origin main", config);
      assert.strictEqual(result.action, "ask");
      assert.strictEqual(result.reason, "Force push rewrites history");
    });

    it("should ask for git push -f", () => {
      const result = checkBash("git push -f origin main", config);
      assert.strictEqual(result.action, "ask");
      assert.strictEqual(result.reason, "Force push rewrites history");
    });

    it("should ask for git push --force-with-lease", () => {
      const result = checkBash("git push --force-with-lease origin main", config);
      assert.strictEqual(result.action, "ask");
      assert.strictEqual(result.reason, "Force push rewrites history");
    });

    it("should ask for bare git push --force-with-lease", () => {
      const result = checkBash("git push --force-with-lease", config);
      assert.strictEqual(result.action, "ask");
      assert.strictEqual(result.reason, "Force push rewrites history");
    });

    it("should allow normal git push", () => {
      const result = checkBash("git push origin main", config);
      assert.strictEqual(result.action, "allow");
    });
  });
});
