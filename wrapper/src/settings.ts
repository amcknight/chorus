import fs from "node:fs";
import path from "node:path";

export const CHORUS_HOOK_MARKER = "chorus-installed";

interface ChorusHookEntry {
  type: "http";
  url: string;
  headers: Record<string, string>;
  _chorus: typeof CHORUS_HOOK_MARKER;
}

interface SettingsShape {
  hooks?: Record<string, Array<{ matcher?: string; hooks: any[] }>>;
  [k: string]: unknown;
}

const HOOK_EVENTS = [
  "Notification",
  "Stop",
  "PermissionRequest",
  "PostToolUseFailure",
  "SessionStart",
  "UserPromptSubmit",
] as const;

export function installChorusHooks(opts: {
  repoPath: string;
  wrapperName: string;
  hubUrl: string;
}): void {
  const dir = path.join(opts.repoPath, ".claude");
  const file = path.join(dir, "settings.local.json");
  fs.mkdirSync(dir, { recursive: true });

  let config: SettingsShape = {};
  if (fs.existsSync(file)) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      config = {};
    }
  }

  config.hooks ??= {};

  const chorusEntry: ChorusHookEntry = {
    type: "http",
    url: opts.hubUrl,
    headers: { "X-Wrapper-Name": opts.wrapperName },
    _chorus: CHORUS_HOOK_MARKER,
  };

  for (const event of HOOK_EVENTS) {
    config.hooks[event] ??= [];
    const buckets = config.hooks[event];

    const alreadyHasChorus = buckets.some((bucket) =>
      bucket.hooks.some(
        (h: any) =>
          h?._chorus === CHORUS_HOOK_MARKER &&
          h?.headers?.["X-Wrapper-Name"] === opts.wrapperName
      )
    );
    if (alreadyHasChorus) continue;

    buckets.push({
      matcher: "*",
      hooks: [chorusEntry],
    });
  }

  fs.writeFileSync(file, JSON.stringify(config, null, 2));
}
