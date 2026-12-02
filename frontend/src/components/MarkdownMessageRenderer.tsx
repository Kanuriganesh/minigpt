"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { vscDarkPlus } from "react-syntax-highlighter/dist/esm/styles/prism";

interface MarkdownMessageRendererProps {
  markdownContent: string;
}

interface CodeBlockCardProps {
  languageName: string;
  rawCodeText: string;
}

function CodeBlockCard({ languageName, rawCodeText }: CodeBlockCardProps) {
  const [hasCopiedCode, setHasCopiedCode] = useState(false);

  async function handleCopyCodeSnippet() {
    await navigator.clipboard.writeText(rawCodeText);
    setHasCopiedCode(true);
    window.setTimeout(() => setHasCopiedCode(false), 2000);
  }

  return (
    <div className="my-3 w-full overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/90 px-3 py-1.5 text-xs text-zinc-400">
        <span className="font-mono lowercase">{languageName || "code"}</span>
        <button
          type="button"
          onClick={() => void handleCopyCodeSnippet()}
          className="rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-200 transition hover:bg-zinc-700"
        >
          {hasCopiedCode ? "Copied!" : "Copy"}
        </button>
      </div>
      <div className="overflow-x-auto">
        <SyntaxHighlighter
          language={languageName || "text"}
          style={vscDarkPlus}
          PreTag="div"
          customStyle={{
            margin: 0,
            padding: "0.85rem 1rem",
            background: "transparent",
            fontSize: "0.8rem",
            lineHeight: "1.55",
          }}
        >
          {rawCodeText}
        </SyntaxHighlighter>
      </div>
    </div>
  );
}

export default function MarkdownMessageRenderer({
  markdownContent,
}: MarkdownMessageRendererProps) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        p({ children }) {
          return (
            <p className="mb-2.5 break-words leading-relaxed last:mb-0">
              {children}
            </p>
          );
        },
        ul({ children }) {
          return (
            <ul className="mb-2.5 list-disc space-y-1 pl-5 last:mb-0">
              {children}
            </ul>
          );
        },
        ol({ children }) {
          return (
            <ol className="mb-2.5 list-decimal space-y-1 pl-5 last:mb-0">
              {children}
            </ol>
          );
        },
        h1({ children }) {
          return (
            <h1 className="mb-2 mt-3 text-base font-bold text-white first:mt-0">
              {children}
            </h1>
          );
        },
        h2({ children }) {
          return (
            <h2 className="mb-2 mt-3 text-sm font-bold text-white first:mt-0">
              {children}
            </h2>
          );
        },
        h3({ children }) {
          return (
            <h3 className="mb-1.5 mt-2.5 text-sm font-semibold text-zinc-200 first:mt-0">
              {children}
            </h3>
          );
        },
        table({ children }) {
          return (
            <div className="my-3 w-full overflow-x-auto rounded-lg border border-zinc-800">
              <table className="w-full border-collapse text-left text-xs">
                {children}
              </table>
            </div>
          );
        },
        th({ children }) {
          return (
            <th className="border-b border-zinc-700 bg-zinc-800/80 px-3 py-2 font-semibold text-zinc-200">
              {children}
            </th>
          );
        },
        td({ children }) {
          return (
            <td className="border-b border-zinc-800/80 px-3 py-2 text-zinc-300">
              {children}
            </td>
          );
        },
        code({ className, children }) {
          const languageMatch = /language-(\w+)/.exec(className || "");
          const normalizedCode = String(children).replace(/\n$/, "");
          const isFencedCodeBlock =
            Boolean(languageMatch) || normalizedCode.includes("\n");

          if (isFencedCodeBlock) {
            return (
              <CodeBlockCard
                languageName={languageMatch?.[1] ?? "text"}
                rawCodeText={normalizedCode}
              />
            );
          }

          return (
            <code className="break-all rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[12px] text-amber-300 sm:break-normal">
              {children}
            </code>
          );
        },
      }}
    >
      {markdownContent}
    </ReactMarkdown>
  );
}