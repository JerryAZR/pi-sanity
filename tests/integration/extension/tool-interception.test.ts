import { describe, it } from "node:test";
import assert from "node:assert";
import * as os from "node:os";
import * as path from "node:path";
import extension from "../../../extension.js";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Mock UI object
function createMockUI() {
  return {
    notify: (message: string, type: string) => {},
    select: (title: string, options: string[], opts?: any) => {
      return Promise.resolve("Block — agent continues its turn");
    },
    input: (title: string, placeholder?: string, opts?: any) => {
      return Promise.resolve(undefined);
    },
    setStatus: (key: string, text: string | undefined) => {},
    setWidget: (key: string, content: string[] | ((tui: any, theme: any) => any) | undefined, options?: any) => {},
  };
}

// Mock ExtensionAPI
function createMockPi(): { pi: any; calls: any[] } {
  const calls: any[] = [];
  const handlers: Map<string, Function> = new Map();

  const pi = {
    on: (event: string, handler: Function) => {
      handlers.set(event, handler);
      calls.push({ type: 'on', event });
    },
    __simulateToolCall: async (event: any, ctx: any) => {
      const handler = handlers.get('tool_call');
      if (!handler) return undefined;
      return await handler(event, ctx);
    },
    __simulateSessionStart: async (event: any, ctx: any) => {
      const handler = handlers.get('session_start');
      if (!handler) return undefined;
      return await handler(event, ctx);
    },
    __simulateToolResult: async (event: any, ctx: any) => {
      const handler = handlers.get('tool_result');
      if (!handler) return undefined;
      return await handler(event, ctx);
    },
  };

  return { pi, calls };
}

function createMockContext(hasUI = true): any {
  return {
    hasUI,
    ui: hasUI ? createMockUI() : undefined,
    abort: () => {},
  };
}

describe("extension tool interception", () => {
  describe("POSIX /tmp path rewrite", () => {
    it("should rewrite /tmp on the write tool on win32 and allow it", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = {
        toolName: "write",
        input: { path: "/tmp/probe.txt", content: "x" },
      };
      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "should allow");
      if (process.platform === "win32") {
        assert.strictEqual(
          event.input.path,
          path.join(os.tmpdir(), "probe.txt"),
        );
      } else {
        assert.strictEqual(event.input.path, "/tmp/probe.txt");
      }
    });

    it("should rewrite /tmp on the read tool on win32 (cross-surface consistency)", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = { toolName: "read", input: { path: "/tmp/probe.txt" } };
      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "should allow");
      if (process.platform === "win32") {
        assert.strictEqual(
          event.input.path,
          path.join(os.tmpdir(), "probe.txt"),
        );
      } else {
        assert.strictEqual(event.input.path, "/tmp/probe.txt");
      }
    });

    it("should never rewrite bash tool input (Git Bash maps /tmp itself)", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = { toolName: "bash", input: { command: "echo hi > /tmp/probe.txt" } };
      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "should allow");
      assert.strictEqual(event.input.command, "echo hi > /tmp/probe.txt");
    });

    it("should not touch non-/tmp paths", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = { toolName: "write", input: { path: "notes.txt", content: "x" } };
      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "should allow");
      assert.strictEqual(event.input.path, "notes.txt");
    });
  });

  describe("registration", () => {
    it("should register for tool_call, tool_result and session_start events", () => {
      const { pi, calls } = createMockPi();
      extension(pi as ExtensionAPI);
      
      assert.ok(calls.some(c => c.type === 'on' && c.event === 'tool_call'),
        "Extension should register for tool_call events");
      assert.ok(calls.some(c => c.type === 'on' && c.event === 'tool_result'),
        "Extension should register for tool_result events");
      assert.ok(calls.some(c => c.type === 'on' && c.event === 'session_start'),
        "Extension should register for session_start events");
    });
  });

  describe("read tool", () => {
    it("should allow reading allowed files", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "read",
        input: { path: "package.json" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.strictEqual(result, undefined, "Should return undefined to allow");
    });

    it("should block reading protected files", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "read",
        input: { path: "~/.ssh/id_rsa" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.ok(result && result.block === true, "Should return block: true");
      assert.ok(result.reason, "Should include reason");
    });

    it("should pass through read when path is missing", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = {
        toolName: "read",
        input: {},
      };

      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "Should not block when path is missing; let framework validate");
    });
  });

  describe("write tool", () => {
    it("should allow writing to allowed locations", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "write",
        input: { path: "test-file.txt" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.strictEqual(result, undefined, "Should return undefined to allow");
    });

    it("should block writing to protected locations", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "write",
        input: { path: "~/.ssh/id_rsa" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.ok(result && result.block === true, "Should return block: true");
      assert.ok(result.reason, "Should include reason");
    });
  });
    it("should pass through write when path is missing", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = {
        toolName: "write",
        input: {},
      };

      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "Should not block when path is missing; let framework validate");
    });

  describe("edit tool", () => {
    it("should allow editing allowed files", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "edit",
        input: { path: "package.json" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.strictEqual(result, undefined, "Should return undefined to allow");
    });

    it("should block editing protected files", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "edit",
        input: { path: "~/.ssh/id_rsa" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.ok(result && result.block === true, "Should return block: true");
    });

    it("should pass through edit when path is missing", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = {
        toolName: "edit",
        input: {},
      };

      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "Should not block when path is missing; let framework validate");
    });
  });
  describe("bash tool", () => {
    it("should allow safe commands", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "bash",
        input: { command: "ls -la" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.strictEqual(result, undefined, "Should return undefined to allow");
    });

    it("should block dangerous commands", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "bash",
        input: { command: "dd if=/dev/zero of=/tmp/test" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.ok(result && result.block === true, "Should return block: true");
      assert.ok(result.reason, "Should include reason");
    });

    it("should block commands with parse errors", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "bash",
        input: { command: 'echo "unclosed' },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.ok(result && result.block === true, "Should return block: true for parse errors");
    });

    it("should pass through bash when command is missing", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const event = {
        toolName: "bash",
        input: {},
      };

      const result = await pi.__simulateToolCall(event, createMockContext());

      assert.strictEqual(result, undefined, "Should not block when command is missing; let framework validate");
    });
  });

  describe("unhandled tools", () => {
    it("should ignore unknown tools", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);
      
      const event = {
        toolName: "unknown_tool",
        input: { something: "value" },
      };
      
      const result = await pi.__simulateToolCall(event, createMockContext());
      
      assert.strictEqual(result, undefined, "Should return undefined for unknown tools");
    });
  });

  describe("UI interaction", () => {
    it("should select 'Allow' to permit operation", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      let selectCalled = false;
      const ctx = createMockContext(true);
      ctx.ui.select = (title: string, options: string[], opts?: any) => {
        selectCalled = true;
        assert.ok(title.includes("Pi-Sanity"), "Title should be Pi-Sanity");
        assert.ok(options.some(o => o.includes("Allow")), "Options should include Allow");
        assert.ok(options.some(o => o.includes("Block — agent continues its turn")), "Options should include Block");
        assert.ok(options.some(o => o.includes("Block with reason…")), "Options should include Block with reason");
        assert.ok(!options.some(o => o.includes("Block & stop")), "Options should not include Block & stop");
        assert.ok(opts && typeof opts.timeout === "number", "Should pass timeout option");
        assert.ok(opts.timeout > 0, "Timeout should be positive");
        return Promise.resolve("Allow");
      };

      const event = {
        toolName: "read",
        input: { path: "~/.aws/credentials" },
      };

      const result = await pi.__simulateToolCall(event, ctx);

      assert.ok(selectCalled, "Should call ui.select for ask actions");
      assert.strictEqual(result, undefined, "Should return undefined to allow");
    });

    it("should select 'Block' to deny operation with alternative hint", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const ctx = createMockContext(true);
      ctx.ui.select = () => Promise.resolve("Block — agent continues its turn");

      const event = {
        toolName: "read",
        input: { path: "~/.aws/credentials" },
      };

      const result = await pi.__simulateToolCall(event, ctx);

      assert.ok(result && result.block === true, "Should block when user selects Block");
      assert.ok(result.reason.endsWith("(blocked by user)"), "Reason should indicate user blocked it without encouraging workarounds");
    });

    it("should select 'Block with reason' and use the typed text verbatim", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const ctx = createMockContext(true);
      ctx.ui.select = () => Promise.resolve("Block with reason…");
      ctx.ui.input = () => Promise.resolve("that path is off-limits here");

      const event = {
        toolName: "read",
        input: { path: "~/.aws/credentials" },
      };

      const result = await pi.__simulateToolCall(event, ctx);

      assert.ok(result && result.block === true, "Should block when user selects Block with reason");
      assert.strictEqual(result.reason, "that path is off-limits here", "Reason should be the user's custom text verbatim");
    });

    it("should fall back to default reason when 'Block with reason' input is cancelled (Esc)", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const ctx = createMockContext(true);
      ctx.ui.select = () => Promise.resolve("Block with reason…");
      ctx.ui.input = () => Promise.resolve(undefined);

      const event = {
        toolName: "read",
        input: { path: "~/.aws/credentials" },
      };

      const result = await pi.__simulateToolCall(event, ctx);

      assert.ok(result && result.block === true, "Should still block when input is cancelled");
      assert.ok(result.reason.endsWith("(blocked by user)"), "Esc should fall back to the default block reason");
    });

    it("should fall back to default reason when 'Block with reason' input is empty", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const ctx = createMockContext(true);
      ctx.ui.select = () => Promise.resolve("Block with reason…");
      ctx.ui.input = () => Promise.resolve("   ");

      const event = {
        toolName: "read",
        input: { path: "~/.aws/credentials" },
      };

      const result = await pi.__simulateToolCall(event, ctx);

      assert.ok(result && result.block === true, "Should still block when input is empty");
      assert.ok(result.reason.endsWith("(blocked by user)"), "Empty input should fall back to the default block reason");
    });

    it("should block on dismiss (no selection) with alternative hint", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const ctx = createMockContext(true);
      ctx.ui.select = () => Promise.resolve(undefined);

      const event = {
        toolName: "read",
        input: { path: "~/.aws/credentials" },
      };

      const result = await pi.__simulateToolCall(event, ctx);

      assert.ok(result && result.block === true, "Should block when dialog is dismissed");
      assert.ok(result.reason.endsWith("(blocked by user)"), "Reason should indicate user blocked it without encouraging workarounds");
    });

    it("should not show UI when UI is not available", async () => {
      const { pi } = createMockPi();
      extension(pi as ExtensionAPI);

      const ctx = createMockContext(false);

      const event = {
        toolName: "write",
        input: { path: "~/.aws/credentials" },
      };

      const result = await pi.__simulateToolCall(event, ctx);

      assert.ok(result && result.block === true, "Should still block even without UI");
    });
  });
});
