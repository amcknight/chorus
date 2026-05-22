import { HookPayload } from "@chorus/proto";
import type { WrapperRegistry } from "./registry.js";
import type { Orchestrator } from "./orchestrator.js";

interface HookContext {
  wrappers: WrapperRegistry;
  orch: Orchestrator;
}

export function handleHook(
  wrapperName: string,
  rawPayload: unknown,
  ctx: HookContext
): void {
  const parseResult = HookPayload.safeParse(rawPayload);
  if (!parseResult.success) {
    console.warn(
      `[hub] malformed hook payload from ${wrapperName}`,
      parseResult.error.issues
    );
    return;
  }
  const payload = parseResult.data;
  if (!ctx.wrappers.get(wrapperName)) {
    console.warn(`[hub] hook for unregistered wrapper ${wrapperName}`);
    return;
  }

  switch (payload.hook_event_name) {
    case "Notification":
      ctx.orch.enqueueAttentionRequest({
        wrapper: wrapperName,
        message: payload.message ?? "Claude needs input",
        priority: "normal",
      });
      ctx.wrappers.updateState(wrapperName, "waiting_for_input", payload.message);
      return;
    case "PermissionRequest":
      ctx.orch.enqueueAttentionRequest({
        wrapper: wrapperName,
        message: payload.message ?? "permission requested",
        priority: "blocking",
      });
      ctx.wrappers.updateState(wrapperName, "waiting_for_input", payload.message);
      return;
    case "Stop":
      // Claude finished a turn — back to idle, awaiting next user input.
      ctx.wrappers.updateState(wrapperName, "idle");
      return;
    case "PostToolUseFailure":
      // Track but don't enqueue; status only.
      ctx.wrappers.updateState(wrapperName, "working", "tool failure");
      return;
    case "SessionStart":
      ctx.wrappers.updateState(wrapperName, "idle");
      return;
    case "UserPromptSubmit":
      ctx.wrappers.updateState(wrapperName, "working");
      return;
  }
}
