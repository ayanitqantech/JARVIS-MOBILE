import { Check, Copy } from "lucide-react";
import {
  Children,
  isValidElement,
  memo,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

interface MarkdownMessageProps {
  content: string;
  isStreaming?: boolean;
}

const SAFE_URL_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

export function sanitizeMarkdownUrl(rawUrl: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("#") || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    return SAFE_URL_PROTOCOLS.has(parsed.protocol.toLowerCase()) ? parsed.toString() : "";
  } catch {
    return "";
  }
}

/**
 * Normalizes line endings and safely closes an unclosed trailing code fence
 * while streaming so partial fenced code blocks render cleanly without layout jumps.
 */
export function stabilizeStreamingMarkdown(
  raw: string,
  isStreaming = false
): string {
  const normalized = (raw || "").replace(/\r\n/g, "\n");
  if (!isStreaming || !normalized) return normalized;

  let openFenceMarker: string | null = null;
  const lines = normalized.split("\n");
  for (const line of lines) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (!match) continue;
    const marker = match[1];
    if (!openFenceMarker) {
      openFenceMarker = marker;
    } else if (
      marker[0] === openFenceMarker[0] &&
      marker.length >= openFenceMarker.length &&
      /^\s*(`{3,}|~{3,})\s*$/.test(line)
    ) {
      openFenceMarker = null;
    }
  }

  if (openFenceMarker) {
    return `${normalized}\n${openFenceMarker}`;
  }
  return normalized;
}

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractNodeText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

function extractCodeLanguage(className?: string): string {
  if (!className) return "text";
  const match = /language-([a-zA-Z0-9_+#.-]+)/.exec(className);
  return match ? match[1] : "text";
}

function CodeBlockContainer({
  language,
  codeText,
  children,
}: {
  language: string;
  codeText: string;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-[#17191e]">
      <div className="flex items-center justify-between border-b border-zinc-200/80 bg-zinc-100/80 px-3.5 py-2 dark:border-zinc-800 dark:bg-[#1e2026]">
        <span className="font-mono text-[11px] font-medium lowercase text-zinc-600 dark:text-zinc-400">
          {language}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`Copy ${language} code`}
          className="inline-flex min-h-[28px] items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700/60 dark:hover:text-zinc-100 transition-colors"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span className="text-emerald-600 dark:text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>Copy code</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[13px] leading-[1.55] text-zinc-800 dark:text-zinc-200 [tab-size:2]">
        {children}
      </pre>
    </div>
  );
}

const markdownComponents: Components = {
  p({ children }) {
    return (
      <p className="my-2.5 first:mt-0 last:mb-0 leading-[1.68] text-zinc-800 dark:text-zinc-100">
        {children}
      </p>
    );
  },
  h1({ children }) {
    return (
      <h1 className="mt-5 mb-2.5 first:mt-0 font-display text-[1.25rem] font-semibold leading-snug tracking-tight text-zinc-950 dark:text-white">
        {children}
      </h1>
    );
  },
  h2({ children }) {
    return (
      <h2 className="mt-4.5 mb-2 first:mt-0 font-display text-[1.1rem] font-semibold leading-snug tracking-tight text-zinc-950 dark:text-white">
        {children}
      </h2>
    );
  },
  h3({ children }) {
    return (
      <h3 className="mt-4 mb-1.5 first:mt-0 font-display text-[1rem] font-semibold leading-snug text-zinc-900 dark:text-zinc-50">
        {children}
      </h3>
    );
  },
  h4({ children }) {
    return (
      <h4 className="mt-3 mb-1 first:mt-0 text-[15px] font-semibold text-zinc-900 dark:text-zinc-100">
        {children}
      </h4>
    );
  },
  ul({ children }) {
    return (
      <ul className="my-2.5 list-disc space-y-1.5 pl-5 text-zinc-800 dark:text-zinc-100 [&>li>ul]:my-1.5 [&>li>ol]:my-1.5">
        {children}
      </ul>
    );
  },
  ol({ children }) {
    return (
      <ol className="my-2.5 list-decimal space-y-1.5 pl-5 text-zinc-800 dark:text-zinc-100 [&>li>ul]:my-1.5 [&>li>ol]:my-1.5">
        {children}
      </ol>
    );
  },
  li({ children }) {
    return <li className="leading-[1.65] pl-0.5">{children}</li>;
  },
  blockquote({ children }) {
    return (
      <blockquote className="my-3 border-l-2 border-zinc-300 pl-3.5 text-zinc-600 dark:border-zinc-600 dark:text-zinc-300 [&>p]:text-inherit">
        {children}
      </blockquote>
    );
  },
  hr() {
    return <hr className="my-4 border-zinc-200 dark:border-zinc-800" />;
  },
  strong({ children }) {
    return (
      <strong className="font-semibold text-zinc-950 dark:text-white">
        {children}
      </strong>
    );
  },
  em({ children }) {
    return <em className="italic">{children}</em>;
  },
  a({ href, children }) {
    const safeHref = sanitizeMarkdownUrl(href || "");
    if (!safeHref) {
      return <span className="underline decoration-zinc-400">{children}</span>;
    }
    return (
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-sky-600 underline decoration-sky-600/40 underline-offset-2 hover:text-sky-700 hover:decoration-sky-700 dark:text-sky-400 dark:decoration-sky-400/40 dark:hover:text-sky-300"
      >
        {children}
      </a>
    );
  },
  table({ children }) {
    return (
      <div className="my-3 w-full overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
        <table className="w-full min-w-max border-collapse text-left text-[13.5px]">
          {children}
        </table>
      </div>
    );
  },
  thead({ children }) {
    return (
      <thead className="border-b border-zinc-200 bg-zinc-50 text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-100">
        {children}
      </thead>
    );
  },
  tbody({ children }) {
    return (
      <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {children}
      </tbody>
    );
  },
  tr({ children }) {
    return (
      <tr className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/35 transition-colors">
        {children}
      </tr>
    );
  },
  th({ children }) {
    return (
      <th className="px-3 py-2 font-semibold whitespace-nowrap">
        {children}
      </th>
    );
  },
  td({ children }) {
    return (
      <td className="px-3 py-2 text-zinc-700 dark:text-zinc-200 align-top">
        {children}
      </td>
    );
  },
  pre({ children }) {
    const childArray = Children.toArray(children);
    const firstChild = childArray[0];
    let language = "text";
    let codeText = "";

    if (
      isValidElement<{ className?: string; children?: ReactNode }>(firstChild)
    ) {
      language = extractCodeLanguage(firstChild.props.className);
      codeText = extractNodeText(firstChild.props.children).replace(/\n$/, "");
    } else {
      codeText = extractNodeText(children).replace(/\n$/, "");
    }

    return (
      <CodeBlockContainer language={language} codeText={codeText}>
        {children as ReactElement}
      </CodeBlockContainer>
    );
  },
  code({ className, children, ...props }) {
    const isBlockCode =
      typeof className === "string" &&
      (className.includes("language-") || className.includes("hljs"));
    if (isBlockCode) {
      return (
        <code className={className} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[0.86em] text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100 break-words"
        {...props}
      >
        {children}
      </code>
    );
  },
};

export const MarkdownMessage = memo(function MarkdownMessage({
  content,
  isStreaming = false,
}: MarkdownMessageProps) {
  const renderedContent = useMemo(
    () => stabilizeStreamingMarkdown(content, isStreaming),
    [content, isStreaming]
  );

  return (
    <div className="jarvis-markdown text-[15px] leading-[1.68] text-zinc-800 dark:text-zinc-100 break-words overflow-x-hidden">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex, [rehypeHighlight, { ignoreMissing: true }]]}
        urlTransform={(url) => sanitizeMarkdownUrl(url)}
        components={markdownComponents}
      >
        {renderedContent}
      </ReactMarkdown>
    </div>
  );
});
