import { useCallback, useMemo } from "react";
import { cn } from "@/components/lib/utils.js";
import { useCompanySiteLinks } from "@/company-sites/links.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { isHttpsUrl, splitPlainText } from "./plainText.js";

/**
 * 收件箱里打开网址的唯一入口：公司网址在右侧并排打开，其他的用系统浏览器，手机上都是新标签页。
 * 不是 https 的地址不打开。
 */
export function useOpenLink(): (url: string) => void {
  const platform = useOptionalPlatform();
  const companySites = useCompanySiteLinks();
  return useCallback(
    (url) => {
      if (!isHttpsUrl(url) || companySites?.openLink(url)) return;
      platform?.openExternal(url);
    },
    [companySites, platform],
  );
}

/** 消息、机器人回复和草稿的正文：保留换行，只有 https 网址可以点。 */
export function InboxPlainText({ text, className }: { text: string; className?: string }) {
  const parts = useMemo(() => splitPlainText(text), [text]);
  const open = useOpenLink();
  return (
    <span className={cn("whitespace-pre-wrap [overflow-wrap:anywhere]", className)}>
      {parts.map((part, index) =>
        part.kind === "text" ? (
          part.text
        ) : (
          <a
            key={index}
            href={part.url}
            target="_blank"
            rel="noreferrer"
            className="rounded-sm text-icon-blue outline-none hover:underline focus-visible:ring-2 focus-visible:ring-input-border-focused"
            onClick={(event) => {
              event.preventDefault();
              open(part.url);
            }}
          >
            {part.url}
          </a>
        ),
      )}
    </span>
  );
}
