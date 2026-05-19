import { z } from "zod";
import { Priority, WrapperState } from "./wrapper.js";

export const Modality = z.enum(["text", "audio_in", "audio_out"]);
export type Modality = z.infer<typeof Modality>;

// ──────────────────────────────────────────────────────────────────────────
// Client → Hub  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const ClientRegisterMessage = z.object({
  type: z.literal("register"),
  modalities: z.array(Modality),
  transport: z.enum(["websocket", "webrtc"]),
});
export type ClientRegisterMessage = z.infer<typeof ClientRegisterMessage>;

export const AcceptAttentionMessage = z.object({
  type: z.literal("accept_attention"),
  wrapper: z.string(),
  eventId: z.string(),
});
export type AcceptAttentionMessage = z.infer<typeof AcceptAttentionMessage>;

export const UserResponseMessage = z.object({
  type: z.literal("user_response"),
  wrapper: z.string(),
  eventId: z.string(),
  text: z.string(),
});
export type UserResponseMessage = z.infer<typeof UserResponseMessage>;

export const ClientToHubMessage = z.discriminatedUnion("type", [
  ClientRegisterMessage,
  AcceptAttentionMessage,
  UserResponseMessage,
]);
export type ClientToHubMessage = z.infer<typeof ClientToHubMessage>;

// ──────────────────────────────────────────────────────────────────────────
// Hub → Client  (over WebSocket)
// ──────────────────────────────────────────────────────────────────────────

export const AttentionRequest = z.object({
  type: z.literal("attention_request"),
  wrapper: z.string(),
  eventId: z.string(),
  message: z.string(),
  priority: Priority,
});
export type AttentionRequest = z.infer<typeof AttentionRequest>;

export const WrapperSnapshot = z.object({
  name: z.string(),
  state: WrapperState,
  summary: z.string().optional(),
});
export type WrapperSnapshot = z.infer<typeof WrapperSnapshot>;

export const QueueUpdate = z.object({
  type: z.literal("queue_update"),
  wrappers: z.array(WrapperSnapshot),
});
export type QueueUpdate = z.infer<typeof QueueUpdate>;

export const HubToClientMessage = z.discriminatedUnion("type", [
  AttentionRequest,
  QueueUpdate,
]);
export type HubToClientMessage = z.infer<typeof HubToClientMessage>;
