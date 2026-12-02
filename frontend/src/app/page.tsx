"use client";

import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import MarkdownMessageRenderer from "@/components/MarkdownMessageRenderer";
import {
  ChatDialogueMessage,
  ChatSessionSummary,
  checkBackendHealth,
  clearSessionHistory,
  fetchAllSessions,
  fetchSessionHistory,
  streamChatReply,
} from "@/lib/chatStreamService";

const SESSION_STORAGE_KEY = "minigpt_active_session_id";
const SESSION_CHANGE_EVENT = "minigpt-session-changed";

function subscribeToSessionStorage(notifyReact: () => void): () => void {
  window.addEventListener("storage", notifyReact);
  window.addEventListener(SESSION_CHANGE_EVENT, notifyReact);
  return () => {
    window.removeEventListener("storage", notifyReact);
    window.removeEventListener(SESSION_CHANGE_EVENT, notifyReact);
  };
}

function getBrowserSessionId(): string {
  let existingSessionId = window.localStorage.getItem(SESSION_STORAGE_KEY);
  if (!existingSessionId) {
    existingSessionId = crypto.randomUUID();
    window.localStorage.setItem(SESSION_STORAGE_KEY, existingSessionId);
  }
  return existingSessionId;
}

function getServerSessionId(): string {
  return "";
}

export default function MiniGptChatPage() {
  const activeSessionId = useSyncExternalStore(
    subscribeToSessionStorage,
    getBrowserSessionId,
    getServerSessionId
  );

  const [isBackendOnline, setIsBackendOnline] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [savedSessions, setSavedSessions] = useState<ChatSessionSummary[]>([]);

  // Separate mobile slide-over state from desktop docked sidebar state so
  // mobile screens start uncluttered without server-rendering hydration mismatches.
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [isDesktopSidebarOpen, setIsDesktopSidebarOpen] = useState(true);

  const [dialogueThread, setDialogueThread] = useState<ChatDialogueMessage[]>(
    []
  );
  const [draftPromptText, setDraftPromptText] = useState("");
  const [isAwaitingStream, setIsAwaitingStream] = useState(false);

  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const activeStreamAbortRef = useRef<AbortController | null>(null);

  const refreshSidebarSessions = useCallback(() => {
    fetchAllSessions()
      .then((sessionsList) => {
        setSavedSessions(sessionsList);
      })
      .catch(() => {
        // Ignore transient network errors while backend boots
      });
  }, []);

  useEffect(() => {
    checkBackendHealth()
      .then((healthStatus) => {
        setIsBackendOnline(true);
        const modelsFromServer =
          healthStatus.available_models?.length > 0
            ? healthStatus.available_models
            : [healthStatus.active_model];
        setAvailableModels(modelsFromServer);
        setSelectedModel(
          (currentModel) => currentModel || healthStatus.active_model
        );
      })
      .catch(() => {
        setIsBackendOnline(false);
      });

    refreshSidebarSessions();
  }, [refreshSidebarSessions]);

  useEffect(() => {
    if (!activeSessionId) return;

    fetchSessionHistory(activeSessionId)
      .then((savedMessages) => {
        setDialogueThread(savedMessages);
      })
      .catch(() => {
        setDialogueThread([]);
      });
  }, [activeSessionId]);

  useEffect(() => {
    bottomAnchorRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [dialogueThread]);

  async function dispatchUserPrompt(rawPromptText: string) {
    const cleanedPrompt = rawPromptText.trim();
    if (!cleanedPrompt || isAwaitingStream || !activeSessionId) return;

    const streamAbortController = new AbortController();
    activeStreamAbortRef.current = streamAbortController;

    setDraftPromptText("");
    setIsAwaitingStream(true);

    setDialogueThread((existingThread) => [
      ...existingThread,
      { role: "user", content: cleanedPrompt },
      { role: "assistant", content: "" },
    ]);

    await streamChatReply(
      activeSessionId,
      cleanedPrompt,
      {
        onToken: (tokenFragment) => {
          setDialogueThread((existingThread) => {
            const updatedThread = [...existingThread];
            const lastBubbleIndex = updatedThread.length - 1;
            const activeAssistantBubble = updatedThread[lastBubbleIndex];

            if (activeAssistantBubble?.role === "assistant") {
              updatedThread[lastBubbleIndex] = {
                ...activeAssistantBubble,
                content: activeAssistantBubble.content + tokenFragment,
              };
            }
            return updatedThread;
          });
        },
        onComplete: () => {
          activeStreamAbortRef.current = null;
          setIsAwaitingStream(false);
          refreshSidebarSessions();
        },
        onError: (errorMessage) => {
          activeStreamAbortRef.current = null;
          setDialogueThread((existingThread) => {
            const updatedThread = [...existingThread];
            const lastBubbleIndex = updatedThread.length - 1;
            if (updatedThread[lastBubbleIndex]?.role === "assistant") {
              updatedThread[lastBubbleIndex] = {
                role: "assistant",
                content: `Stream interrupted: ${errorMessage}`,
              };
            }
            return updatedThread;
          });
          setIsAwaitingStream(false);
        },
      },
      streamAbortController.signal,
      selectedModel || undefined
    );
  }

  function handleStopGeneration() {
    activeStreamAbortRef.current?.abort();
    activeStreamAbortRef.current = null;
    setIsAwaitingStream(false);
  }

  function handleComposerSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    void dispatchUserPrompt(draftPromptText);
  }

  function handleComposerKeyDown(
    keyboardEvent: KeyboardEvent<HTMLTextAreaElement>
  ) {
    if (keyboardEvent.key === "Enter" && !keyboardEvent.shiftKey) {
      keyboardEvent.preventDefault();
      void dispatchUserPrompt(draftPromptText);
    }
  }

  function handleStartNewChat() {
    if (isAwaitingStream) return;

    const freshSessionId = crypto.randomUUID();
    window.localStorage.setItem(SESSION_STORAGE_KEY, freshSessionId);
    window.dispatchEvent(new Event(SESSION_CHANGE_EVENT));
    setDialogueThread([]);
    setIsMobileDrawerOpen(false);
  }

  function handleSelectSavedSession(targetSessionId: string) {
    if (isAwaitingStream) return;

    if (targetSessionId !== activeSessionId) {
      window.localStorage.setItem(SESSION_STORAGE_KEY, targetSessionId);
      window.dispatchEvent(new Event(SESSION_CHANGE_EVENT));
    }
    setIsMobileDrawerOpen(false);
  }

  async function handleDeleteSavedSession(targetSessionId: string) {
    if (isAwaitingStream) return;

    try {
      await clearSessionHistory(targetSessionId);
    } catch {
      return;
    }

    setSavedSessions((existingSessions) =>
      existingSessions.filter((item) => item.session_id !== targetSessionId)
    );

    if (targetSessionId === activeSessionId) {
      const freshSessionId = crypto.randomUUID();
      window.localStorage.setItem(SESSION_STORAGE_KEY, freshSessionId);
      window.dispatchEvent(new Event(SESSION_CHANGE_EVENT));
      setDialogueThread([]);
    }
  }

  function renderSidebarContents(showMobileCloseButton: boolean) {
    return (
      <>
        <div className="flex items-center gap-2 p-3">
          <button
            type="button"
            onClick={handleStartNewChat}
            disabled={isAwaitingStream}
            className="flex min-h-9 flex-1 items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-zinc-700 disabled:opacity-40"
          >
            <span>+ New Chat</span>
          </button>

          {showMobileCloseButton && (
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(false)}
              aria-label="Close sidebar"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-700 bg-zinc-800 text-xs text-zinc-300 hover:bg-zinc-700"
            >
              ✕
            </button>
          )}
        </div>

        <div className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
          Recent Chats
        </div>

        <div className="flex-1 space-y-1 overflow-y-auto px-2 pb-4">
          {savedSessions.length === 0 ? (
            <p className="px-2 py-4 text-xs text-zinc-500">
              Your saved conversations will appear here.
            </p>
          ) : (
            savedSessions.map((sessionItem) => {
              const isSelectedSession =
                sessionItem.session_id === activeSessionId;

              return (
                <div
                  key={sessionItem.session_id}
                  className={`group flex min-h-9 items-center justify-between rounded-lg px-2.5 py-1.5 text-xs transition ${
                    isSelectedSession
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      handleSelectSavedSession(sessionItem.session_id)
                    }
                    className="min-w-0 flex-1 truncate pr-2 text-left"
                    title={sessionItem.title}
                  >
                    {sessionItem.title}
                  </button>

                  {/* Always visible on touch devices; hover-revealed on desktop */}
                  <button
                    type="button"
                    onClick={() =>
                      void handleDeleteSavedSession(sessionItem.session_id)
                    }
                    title="Delete chat"
                    aria-label={`Delete ${sessionItem.title}`}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[11px] text-zinc-400 opacity-100 transition hover:bg-red-950 hover:text-red-300 md:opacity-0 md:group-hover:opacity-100"
                  >
                    ✕
                  </button>
                </div>
              );
            })
          )}
        </div>
      </>
    );
  }

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-zinc-950 text-zinc-100">
      {/* Mobile Slide-Over Drawer & Backdrop (< 768px) */}
      {isMobileDrawerOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <button
            type="button"
            aria-label="Close navigation drawer"
            onClick={() => setIsMobileDrawerOpen(false)}
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
          />
          <aside className="relative z-10 flex w-72 max-w-[82vw] flex-col border-r border-zinc-800 bg-zinc-900 shadow-2xl">
            {renderSidebarContents(true)}
          </aside>
        </div>
      )}

      {/* Desktop Docked Sidebar (>= 768px) */}
      {isDesktopSidebarOpen && (
        <aside className="hidden md:flex md:w-72 md:shrink-0 md:flex-col md:border-r md:border-zinc-800 md:bg-zinc-900/90">
          {renderSidebarContents(false)}
        </aside>
      )}

      {/* Main Conversation Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/80 px-3 py-2.5 backdrop-blur sm:px-5 sm:py-3">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            {/* Mobile Drawer Trigger */}
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-800 text-xs text-zinc-300 hover:bg-zinc-700 md:hidden"
              aria-label="Open chat history"
            >
              ☰
            </button>

            {/* Desktop Sidebar Collapse Trigger */}
            <button
              type="button"
              onClick={() => setIsDesktopSidebarOpen((open) => !open)}
              className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-800 text-xs text-zinc-300 hover:bg-zinc-700 md:flex"
              title="Toggle chat history sidebar"
            >
              ☰
            </button>

            <h1 className="truncate text-base font-semibold tracking-tight text-white sm:text-lg">
              MiniGPT
            </h1>

            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium sm:px-2.5 sm:text-xs ${
                isBackendOnline
                  ? "border-emerald-800 bg-emerald-950/80 text-emerald-300"
                  : "border-red-800 bg-red-950/80 text-red-300"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isBackendOnline ? "bg-emerald-400" : "bg-red-400"
                }`}
              />
              <span className="hidden xs:inline sm:inline">
                {isBackendOnline ? "Online" : "Offline"}
              </span>
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <label
              htmlFor="model-selector"
              className="hidden text-xs text-zinc-400 lg:inline"
            >
              Model:
            </label>
            <select
              id="model-selector"
              value={selectedModel}
              onChange={(changeEvent) =>
                setSelectedModel(changeEvent.target.value)
              }
              disabled={isAwaitingStream || availableModels.length === 0}
              className="max-w-[145px] truncate rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-200 focus:border-blue-500 focus:outline-none disabled:opacity-40 sm:max-w-[210px] sm:px-3"
            >
              {availableModels.map((modelId) => (
                <option key={modelId} value={modelId}>
                  {modelId}
                </option>
              ))}
            </select>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto px-3 py-4 sm:px-5 sm:py-6">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-3.5 sm:gap-4">
            {dialogueThread.length === 0 ? (
              <div className="mt-10 rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-5 text-center sm:mt-20 sm:p-8">
                <h2 className="text-sm font-medium text-zinc-200 sm:text-base">
                  What are we building today, Ganesh?
                </h2>
                <p className="mt-1.5 text-xs text-zinc-400 sm:text-sm">
                  Switch models anytime from the top-right menu, or open past
                  conversations from the menu on the left.
                </p>
              </div>
            ) : (
              dialogueThread.map((dialogueBubble, bubbleIndex) => {
                const isUserBubble = dialogueBubble.role === "user";
                const isCurrentlyStreamingBubble =
                  !isUserBubble &&
                  isAwaitingStream &&
                  bubbleIndex === dialogueThread.length - 1;

                return (
                  <div
                    key={`${dialogueBubble.role}-${bubbleIndex}`}
                    className={`flex ${
                      isUserBubble ? "justify-end" : "justify-start"
                    }`}
                  >
                    <div
                      className={`min-w-0 max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed sm:max-w-[84%] sm:px-4 sm:py-3 ${
                        isUserBubble
                          ? "whitespace-pre-wrap break-words bg-blue-600 text-white"
                          : "border border-zinc-800 bg-zinc-900 text-zinc-100"
                      }`}
                    >
                      {!isUserBubble && (
                        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 sm:mb-1.5 sm:text-[11px]">
                          MiniGPT
                        </div>
                      )}

                      {isUserBubble ? (
                        dialogueBubble.content
                      ) : (
                        <MarkdownMessageRenderer
                          markdownContent={dialogueBubble.content}
                        />
                      )}

                      {isCurrentlyStreamingBubble && (
                        <span className="ml-1 inline-block h-4 w-1.5 animate-pulse bg-blue-400 align-middle" />
                      )}
                    </div>
                  </div>
                );
              })
            )}
            <div ref={bottomAnchorRef} />
          </div>
        </main>

        <footer className="border-t border-zinc-800 bg-zinc-900/80 px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-4 sm:py-4">
          <form
            onSubmit={handleComposerSubmit}
            className="mx-auto flex w-full max-w-3xl items-end gap-2 sm:gap-3"
          >
            <textarea
              rows={1}
              value={draftPromptText}
              onChange={(changeEvent) =>
                setDraftPromptText(changeEvent.target.value)
              }
              onKeyDown={handleComposerKeyDown}
              placeholder="Message MiniGPT..."
              className="max-h-36 min-w-0 flex-1 resize-none rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder-zinc-500 focus:border-blue-500 focus:outline-none sm:max-h-40 sm:px-4 sm:py-3"
            />

            {isAwaitingStream ? (
              <button
                type="button"
                onClick={handleStopGeneration}
                className="shrink-0 rounded-xl border border-red-700/80 bg-red-950/90 px-4 py-2.5 text-sm font-medium text-red-200 transition hover:bg-red-900 sm:px-5 sm:py-3"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!isBackendOnline || !draftPromptText.trim()}
                className="shrink-0 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-blue-500 disabled:opacity-40 sm:px-5 sm:py-3"
              >
                Send
              </button>
            )}
          </form>
        </footer>
      </div>
    </div>
  );
}