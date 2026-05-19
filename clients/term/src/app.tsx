import React, { useLayoutEffect, useState } from "react";
import { Box, Text, useInput } from "ink";
import type {
  HubToClientMessage,
  ClientToHubMessage,
  WrapperSnapshot,
  AttentionRequest,
} from "@chorus/proto";

type HubBind = (
  onMessage: (m: HubToClientMessage) => void,
  onState: (s: "connected" | "disconnected") => void
) => void;

interface AppProps {
  bindHub: HubBind;
  sendToHub: (m: ClientToHubMessage) => void;
}

export function App({ bindHub, sendToHub }: AppProps) {
  const [connection, setConnection] = useState<"connected" | "disconnected">(
    "disconnected"
  );
  const [wrappers, setWrappers] = useState<WrapperSnapshot[]>([]);
  const [pending, setPending] = useState<AttentionRequest | undefined>();
  const [input, setInput] = useState("");

  useLayoutEffect(() => {
    bindHub(
      (m) => {
        if (m.type === "queue_update") {
          setWrappers(m.wrappers);
        } else if (m.type === "attention_request") {
          setPending(m);
        }
      },
      (s) => setConnection(s)
    );
  }, [bindHub]);

  useInput((ch, key) => {
    if (!pending) return;
    if (key.return) {
      sendToHub({
        type: "user_response",
        wrapper: pending.wrapper,
        eventId: pending.eventId,
        text: input,
      });
      setPending(undefined);
      setInput("");
      return;
    }
    if (key.backspace || key.delete) {
      setInput((s) => s.slice(0, -1));
      return;
    }
    if (key.escape) {
      setPending(undefined);
      setInput("");
      return;
    }
    if (ch && !key.ctrl && !key.meta) {
      setInput((s) => s + ch);
    }
  });

  return (
    <Box flexDirection="column" padding={1}>
      <Text bold>chorus tui</Text>
      <Text>
        hub:{" "}
        <Text color={connection === "connected" ? "green" : "red"}>
          {connection}
        </Text>
      </Text>

      <Box marginTop={1} flexDirection="column">
        <Text underline>wrappers</Text>
        {wrappers.length === 0 ? (
          <Text dimColor>(none connected)</Text>
        ) : (
          wrappers.map((w) => (
            <Text key={w.name}>
              {w.name} — {w.state}
              {w.summary ? ` (${w.summary})` : ""}
            </Text>
          ))
        )}
      </Box>

      <Box marginTop={1} flexDirection="column">
        <Text underline>pending</Text>
        {pending ? (
          <Box flexDirection="column">
            <Text>
              <Text color={pending.priority === "blocking" ? "red" : "yellow"}>
                [{pending.priority}]
              </Text>{" "}
              {pending.wrapper}: {pending.message}
            </Text>
            <Text>
              reply › <Text color="cyan">{input}</Text>
              <Text>▌</Text>
            </Text>
            <Text dimColor>Enter to send · Esc to dismiss</Text>
          </Box>
        ) : (
          <Text dimColor>(no pending requests)</Text>
        )}
      </Box>
    </Box>
  );
}
