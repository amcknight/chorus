import { z } from "zod";

export const Capability = z.enum(["text_input", "interrupt", "status"]);
export type Capability = z.infer<typeof Capability>;

export const WrapperState = z.enum([
  "starting",
  "working",
  "idle",
  "waiting_for_input",
  "finished",
]);
export type WrapperState = z.infer<typeof WrapperState>;

export const Priority = z.enum(["blocking", "normal", "muted"]);
export type Priority = z.infer<typeof Priority>;

// ──────────────────────────────────────────────────────────────────────────
// Wrapper → Hub  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const RegisterMessage = z.object({
  type: z.literal("register"),
  name: z.string().min(1),
  repoPath: z.string().min(1),
  capabilities: z.array(Capability),
});
export type RegisterMessage = z.infer<typeof RegisterMessage>;

export const StatusMessage = z.object({
  type: z.literal("status"),
  state: WrapperState,
  summary: z.string().optional(),
});
export type StatusMessage = z.infer<typeof StatusMessage>;

export const WrapperToHubMessage = z.discriminatedUnion("type", [
  RegisterMessage,
  StatusMessage,
]);
export type WrapperToHubMessage = z.infer<typeof WrapperToHubMessage>;

// ──────────────────────────────────────────────────────────────────────────
// Hub → Wrapper  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const InjectInputMessage = z.object({
  type: z.literal("inject_input"),
  forEvent: z.string(),
  text: z.string(),
});
export type InjectInputMessage = z.infer<typeof InjectInputMessage>;

// Raw key injection — no implicit newline. For single keystrokes ('y'),
// arrow sequences ('\x1b[A'), or anything that an Enter-terminated line
// would mangle.
export const InjectKeysMessage = z.object({
  type: z.literal("inject_keys"),
  forEvent: z.string(),
  text: z.string(),
});
export type InjectKeysMessage = z.infer<typeof InjectKeysMessage>;

export const InterruptMessage = z.object({
  type: z.literal("interrupt"),
});
export type InterruptMessage = z.infer<typeof InterruptMessage>;

export const SetPriorityMessage = z.object({
  type: z.literal("set_priority"),
  priority: Priority,
});
export type SetPriorityMessage = z.infer<typeof SetPriorityMessage>;

export const HubToWrapperMessage = z.discriminatedUnion("type", [
  InjectInputMessage,
  InjectKeysMessage,
  InterruptMessage,
  SetPriorityMessage,
]);
export type HubToWrapperMessage = z.infer<typeof HubToWrapperMessage>;
