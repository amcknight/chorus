import { z } from "zod";

// Subset of hook events we care about in Phase 1.
export const HookEventName = z.enum([
  "Notification",
  "Stop",
  "PermissionRequest",
  "PostToolUseFailure",
  "SessionStart",
  "UserPromptSubmit",
]);
export type HookEventName = z.infer<typeof HookEventName>;

// Common envelope sent to every HTTP hook by Claude Code.
// Additional event-specific fields exist; we keep this permissive with passthrough.
export const HookPayload = z
  .object({
    session_id: z.string(),
    transcript_path: z.string().optional(),
    cwd: z.string().optional(),
    hook_event_name: HookEventName,
    message: z.string().optional(),
    tool_name: z.string().optional(),
    tool_input: z.unknown().optional(),
  })
  .passthrough();
export type HookPayload = z.infer<typeof HookPayload>;
