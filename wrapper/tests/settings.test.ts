import { describe, it, expect, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { installChorusHooks, CHORUS_HOOK_MARKER } from "../src/settings.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chorus-test-"));
});

describe("installChorusHooks", () => {
  it("creates .claude/settings.local.json if missing", () => {
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const file = path.join(tmpDir, ".claude", "settings.local.json");
    expect(fs.existsSync(file)).toBe(true);
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(config.hooks.Notification).toBeDefined();
    expect(config.hooks.Stop).toBeDefined();
  });

  it("preserves existing unrelated hooks", () => {
    const file = path.join(tmpDir, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "echo hi" }],
            },
          ],
        },
      })
    );
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(config.hooks.PreToolUse[0].hooks[0].command).toBe("echo hi");
    expect(config.hooks.Notification).toBeDefined();
  });

  it("is idempotent — second call does not add duplicate", () => {
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const config = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".claude", "settings.local.json"),
        "utf8"
      )
    );
    const chorusEntries = config.hooks.Notification.filter((entry: any) =>
      entry.hooks.some((h: any) => h._chorus === CHORUS_HOOK_MARKER)
    );
    expect(chorusEntries).toHaveLength(1);
  });

  it("includes X-Wrapper-Name header", () => {
    installChorusHooks({
      repoPath: tmpDir,
      wrapperName: "backend",
      hubUrl: "http://127.0.0.1:7681/hook",
    });
    const config = JSON.parse(
      fs.readFileSync(
        path.join(tmpDir, ".claude", "settings.local.json"),
        "utf8"
      )
    );
    const hook = config.hooks.Notification[0].hooks[0];
    expect(hook.type).toBe("http");
    expect(hook.url).toBe("http://127.0.0.1:7681/hook");
    expect(hook.headers["X-Wrapper-Name"]).toBe("backend");
  });
});
