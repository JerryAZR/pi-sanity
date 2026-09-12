import { describe, it } from "node:test";
import assert from "node:assert";
import {
  rewritePosixTmpPath,
  rewriteToolPathParam,
} from "../../src/tmp-rewrite.js";
import { loadDefaultConfig } from "../../src/index.js";

// Synthetic temp dir: pure function takes it as a parameter, so tests are
// host-independent. win32 joining must hold regardless of the host OS.
const TMP = "C:\\Users\\test\\AppData\\Local\\Temp";

describe("rewritePosixTmpPath", () => {
  describe("win32", () => {
    it("should rewrite /tmp exactly to the temp dir", () => {
      assert.strictEqual(rewritePosixTmpPath("/tmp", TMP, "win32"), TMP);
    });

    it("should rewrite /tmp/... to temp dir subpaths", () => {
      assert.strictEqual(
        rewritePosixTmpPath("/tmp/a.log", TMP, "win32"),
        "C:\\Users\\test\\AppData\\Local\\Temp\\a.log",
      );
      assert.strictEqual(
        rewritePosixTmpPath("/tmp/sub/dir/b.log", TMP, "win32"),
        "C:\\Users\\test\\AppData\\Local\\Temp\\sub\\dir\\b.log",
      );
    });

    it("should normalize before rewriting", () => {
      assert.strictEqual(
        rewritePosixTmpPath("/tmp/./a//b", TMP, "win32"),
        "C:\\Users\\test\\AppData\\Local\\Temp\\a\\b",
      );
      assert.strictEqual(
        rewritePosixTmpPath("/tmp/", TMP, "win32"),
        TMP,
      );
    });

    it("should not rewrite paths escaping /tmp via traversal", () => {
      assert.strictEqual(
        rewritePosixTmpPath("/tmp/../etc/x", TMP, "win32"),
        "/tmp/../etc/x",
      );
    });

    it("should not rewrite lookalike paths", () => {
      assert.strictEqual(rewritePosixTmpPath("/tmpfoo", TMP, "win32"), "/tmpfoo");
      assert.strictEqual(rewritePosixTmpPath("C:/tmp/a", TMP, "win32"), "C:/tmp/a");
      assert.strictEqual(rewritePosixTmpPath("C:\\tmp\\a", TMP, "win32"), "C:\\tmp\\a");
      assert.strictEqual(rewritePosixTmpPath("tmp/a", TMP, "win32"), "tmp/a");
      assert.strictEqual(rewritePosixTmpPath("file.txt", TMP, "win32"), "file.txt");
      assert.strictEqual(rewritePosixTmpPath("/etc/passwd", TMP, "win32"), "/etc/passwd");
    });
  });

  describe("non-win32 platforms", () => {
    it("should never rewrite on linux (real /tmp, incl. WSL)", () => {
      assert.strictEqual(
        rewritePosixTmpPath("/tmp/a.log", TMP, "linux"),
        "/tmp/a.log",
      );
    });

    it("should never rewrite on darwin (real /tmp symlink)", () => {
      assert.strictEqual(
        rewritePosixTmpPath("/tmp/a.log", TMP, "darwin"),
        "/tmp/a.log",
      );
    });
  });
});

describe("rewriteToolPathParam", () => {
  const config = loadDefaultConfig();

  it("should rewrite the path param of the write tool on win32", () => {
    const input: Record<string, unknown> = { path: "/tmp/probe.txt", content: "x" };
    const changed = rewriteToolPathParam("write", input, TMP, config, "win32");
    assert.strictEqual(changed, true);
    assert.strictEqual(
      input.path,
      "C:\\Users\\test\\AppData\\Local\\Temp\\probe.txt",
    );
  });

  it("should rewrite the path param of the read and edit tools on win32", () => {
    const read: Record<string, unknown> = { path: "/tmp/probe.txt" };
    const edit: Record<string, unknown> = { path: "/tmp/probe.txt", oldText: "a", newText: "b" };
    assert.strictEqual(rewriteToolPathParam("read", read, TMP, config, "win32"), true);
    assert.strictEqual(rewriteToolPathParam("edit", edit, TMP, config, "win32"), true);
    assert.strictEqual(read.path, "C:\\Users\\test\\AppData\\Local\\Temp\\probe.txt");
    assert.strictEqual(edit.path, "C:\\Users\\test\\AppData\\Local\\Temp\\probe.txt");
  });

  it("should never rewrite bash tool input (Git Bash handles /tmp itself)", () => {
    const input: Record<string, unknown> = { command: "echo hi > /tmp/probe.txt" };
    const changed = rewriteToolPathParam("bash", input, TMP, config, "win32");
    assert.strictEqual(changed, false);
    assert.strictEqual(input.command, "echo hi > /tmp/probe.txt");
  });

  it("should not rewrite on non-win32 platforms", () => {
    const input: Record<string, unknown> = { path: "/tmp/probe.txt" };
    const changed = rewriteToolPathParam("write", input, TMP, config, "linux");
    assert.strictEqual(changed, false);
    assert.strictEqual(input.path, "/tmp/probe.txt");
  });

  it("should leave non-/tmp paths untouched", () => {
    const input: Record<string, unknown> = { path: "notes.txt", content: "x" };
    const changed = rewriteToolPathParam("write", input, TMP, config, "win32");
    assert.strictEqual(changed, false);
    assert.strictEqual(input.path, "notes.txt");
  });

  it("should leave unlisted tools untouched", () => {
    const input: Record<string, unknown> = { path: "/tmp/probe.txt" };
    const changed = rewriteToolPathParam("glob", input, TMP, config, "win32");
    assert.strictEqual(changed, false);
    assert.strictEqual(input.path, "/tmp/probe.txt");
  });
});
