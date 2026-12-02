export interface BackendHealthStatus {
  status: string;
  active_model: string;
  available_models: string[];
}

export interface ChatDialogueMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatSessionSummary {
  session_id: string;
  title: string;
  updated_at: string;
}

export interface StreamHandlers {
  onToken: (tokenFragment: string) => void;
  onComplete: () => void;
  onError: (errorMessage: string) => void;
}

function resolveApiBaseUrl(): string {
  const configuredApiUrl = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();

  if (!configuredApiUrl) {
    throw new Error(
      "NEXT_PUBLIC_API_BASE_URL is missing from frontend/.env.local"
    );
  }

  return configuredApiUrl.replace(/\/+$/, "");
}

const apiBaseUrl = resolveApiBaseUrl();

export async function checkBackendHealth(): Promise<BackendHealthStatus> {
  const healthResponse = await fetch(`${apiBaseUrl}/health`, {
    cache: "no-store",
  });

  if (!healthResponse.ok) {
    throw new Error(`Health check failed with HTTP ${healthResponse.status}`);
  }

  return healthResponse.json() as Promise<BackendHealthStatus>;
}

export async function fetchAllSessions(): Promise<ChatSessionSummary[]> {
  const sessionsResponse = await fetch(`${apiBaseUrl}/sessions`, {
    cache: "no-store",
  });

  if (!sessionsResponse.ok) {
    throw new Error(
      `Failed to load saved sessions (HTTP ${sessionsResponse.status})`
    );
  }

  const payload = (await sessionsResponse.json()) as {
    sessions: ChatSessionSummary[];
  };

  return payload.sessions ?? [];
}

export async function fetchSessionHistory(
  sessionId: string
): Promise<ChatDialogueMessage[]> {
  const encodedSessionId = encodeURIComponent(sessionId);
  const historyResponse = await fetch(
    `${apiBaseUrl}/sessions/${encodedSessionId}`,
    { cache: "no-store" }
  );

  if (!historyResponse.ok) {
    throw new Error(
      `Failed to load session history (HTTP ${historyResponse.status})`
    );
  }

  const sessionPayload = (await historyResponse.json()) as {
    session_id: string;
    messages: ChatDialogueMessage[];
  };

  return sessionPayload.messages ?? [];
}

export async function clearSessionHistory(sessionId: string): Promise<void> {
  const encodedSessionId = encodeURIComponent(sessionId);
  const clearResponse = await fetch(
    `${apiBaseUrl}/sessions/${encodedSessionId}`,
    { method: "DELETE" }
  );

  if (!clearResponse.ok) {
    throw new Error(`Failed to clear session (HTTP ${clearResponse.status})`);
  }
}

export async function streamChatReply(
  sessionId: string,
  userPrompt: string,
  handlers: StreamHandlers,
  abortSignal?: AbortSignal,
  selectedModel?: string
): Promise<void> {
  try {
    const streamResponse = await fetch(`${apiBaseUrl}/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: sessionId,
        user_prompt: userPrompt,
        model: selectedModel,
      }),
      signal: abortSignal,
    });

    if (!streamResponse.ok || !streamResponse.body) {
      handlers.onError(`Server rejected stream (HTTP ${streamResponse.status})`);
      return;
    }

    const responseReader = streamResponse.body.getReader();
    const utf8Decoder = new TextDecoder("utf-8");
    let incompleteSseBuffer = "";

    while (true) {
      const { value: rawChunk, done: streamClosed } =
        await responseReader.read();
      if (streamClosed) break;

      incompleteSseBuffer += utf8Decoder.decode(rawChunk, { stream: true });
      const sseLines = incompleteSseBuffer.split("\n");
      incompleteSseBuffer = sseLines.pop() ?? "";

      for (const singleLine of sseLines) {
        const trimmedLine = singleLine.trim();
        if (!trimmedLine.startsWith("data: ")) continue;

        const serializedPayload = trimmedLine.slice(6);
        const parsedEvent = JSON.parse(serializedPayload) as {
          token?: string;
          done?: boolean;
          error?: string;
        };

        if (parsedEvent.error) {
          handlers.onError(parsedEvent.error);
          return;
        }

        if (parsedEvent.token) {
          handlers.onToken(parsedEvent.token);
        }

        if (parsedEvent.done) {
          handlers.onComplete();
          return;
        }
      }
    }

    handlers.onComplete();
  } catch (streamError) {
    if (streamError instanceof DOMException && streamError.name === "AbortError") {
      handlers.onComplete();
      return;
    }

    const fallbackMessage =
      streamError instanceof Error ? streamError.message : "Network stream error";
    handlers.onError(fallbackMessage);
  }
}