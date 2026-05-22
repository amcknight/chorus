import fs from "node:fs";
import path from "node:path";
import { installChorusHooks } from "./settings.js";
import { HubClient } from "./hubClient.js";
import { PtyHost } from "./ptyHost.js";

// ConPTY's CreateProcess does not honour PATHEXT for bare names, so on Windows
// we resolve `claude` against PATH ourselves and pick whichever shim/exe exists
// (npm install gives claude.cmd, the standalone installer gives claude.exe).
function resolveDefaultCommand(): string {
  if (process.platform !== "win32") return "claude";
  const exts = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean);
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, "claude" + ext);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "claude.exe";
}

interface ParsedArgs {
  name: string;
  repo: string;
  hubHttp: string;          // for hook URL
  hubWs: string;            // for websocket URL
  command: string;
  args: string[];
}

function parseArgs(): ParsedArgs {
  const argv = process.argv.slice(2);
  let name: string | undefined;
  let repo: string | undefined;
  let hub = "http://127.0.0.1:7681";
  let command: string | undefined;
  const passthrough: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--name=")) name = a.slice("--name=".length);
    else if (a === "--name") name = argv[++i];
    else if (a.startsWith("--repo=")) repo = a.slice("--repo=".length);
    else if (a === "--repo") repo = argv[++i];
    else if (a.startsWith("--hub=")) hub = a.slice("--hub=".length);
    else if (a === "--hub") hub = argv[++i]!;
    else if (a.startsWith("--command=")) command = a.slice("--command=".length);
    else if (a === "--command") command = argv[++i];
    else passthrough.push(a);
  }

  if (!name) {
    console.error("Usage: chorus-wrapper --name=<name> [--repo=<path>] [--hub=<url>] [--command=<bin>] [-- ...claude args]");
    process.exit(2);
  }

  repo ??= process.cwd();
  command ??= resolveDefaultCommand();

  return {
    name,
    repo: path.resolve(repo),
    hubHttp: `${hub.replace(/\/$/, "")}/hook`,
    hubWs: `${hub.replace(/^http/, "ws").replace(/\/$/, "")}/wrapper`,
    command,
    args: passthrough,
  };
}

const cfg = parseArgs();

// Step 1: install hooks in target repo (idempotent)
try {
  installChorusHooks({
    repoPath: cfg.repo,
    wrapperName: cfg.name,
    hubUrl: cfg.hubHttp,
  });
} catch (err) {
  console.error("[wrapper] failed to install hooks", err);
  // Continue anyway — we degrade to a normal terminal.
}

// Step 2: start the hub client (non-blocking, retries forever)
const ptyHost = new PtyHost({
  command: cfg.command,
  args: cfg.args,
  cwd: cfg.repo,
  onExit: (code) => {
    hubClient.stop();
    process.exit(code);
  },
});

const hubClient = new HubClient({
  hubUrl: cfg.hubWs,
  wrapperName: cfg.name,
  repoPath: cfg.repo,
  capabilities: ["text_input", "interrupt"],
  onMessage: (msg) => {
    if (msg.type === "inject_input") {
      ptyHost.writeInjectedInput(msg.text);
    } else if (msg.type === "inject_keys") {
      ptyHost.writeKeys(msg.text);
    } else if (msg.type === "interrupt") {
      ptyHost.interrupt();
    }
    // set_priority: noop for now
  },
});
hubClient.start();

// Step 3: spawn claude in PTY and hand the terminal over
ptyHost.start();

process.on("SIGINT", () => {
  ptyHost.stop();
});
