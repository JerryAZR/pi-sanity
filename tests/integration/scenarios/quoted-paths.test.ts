import { describe, it } from "node:test";
import assert from "node:assert";
import * as os from "node:os";
import { checkBash, loadDefaultConfig } from "../../../src/index.js";

const isWindows = os.platform() === "win32";

/**
 * Quoted-path security: quotes are shell syntax, not path content.
 * `rm "/etc/passwd"` must be treated exactly like `rm /etc/passwd`.
 * Historically, quoted paths resolved against CWD and bypassed checks.
 */
describe("quoted path scenarios", () => {
  const config = loadDefaultConfig();

  it("should deny double-quoted absolute path", () => {
    const result = checkBash('rm "/etc/passwd"', config);
    assert.strictEqual(result.action, "deny");
  });

  it("should deny single-quoted absolute path", () => {
    const result = checkBash("rm '/etc/passwd'", config);
    assert.strictEqual(result.action, "deny");
  });

  it("should deny quoted destination in cp", () => {
    const result = checkBash('cp "file.txt" "/etc/evil"', config);
    assert.strictEqual(result.action, "deny");
  });

  it("should deny quoted redirect target", () => {
    const result = checkBash('echo x > "/etc/passwd"', config);
    assert.strictEqual(result.action, "deny");
  });

  it("should detect quoted flags", () => {
    const result = checkBash('git push "--force" origin main', config);
    assert.strictEqual(result.action, "ask");
  });

  it("should follow quoted cd targets", () => {
    const result = checkBash('cd "/etc" && rm conf', config);
    assert.strictEqual(result.action, "deny");
  });

  it("should still allow quoted relative paths in CWD", () => {
    const result = checkBash('rm "my notes.txt"', config);
    assert.strictEqual(result.action, "allow");
  });

  // On POSIX, C:/... is a literal relative filename, not a system path;
  // only win32 resolves drive-absolute paths.
  it("should deny Windows-style quoted system path", { skip: !isWindows }, () => {
    const result = checkBash('rm "C:/Windows/system32/config"', config);
    assert.strictEqual(result.action, "deny");
  });
});
