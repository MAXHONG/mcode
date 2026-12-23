import type { LibraryOriginalBlock, LibraryOriginalView } from "@mcode/shared";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/** 原文按纯文字显示，不当作 Markdown 或 HTML 渲染：内容来自外部文件，不能带出链接和图片。 */
export function LibraryOriginalBlocks({ view }: { view: LibraryOriginalView }) {
  const { intl } = useMcodeIntl();
  const more = (id: string) => (
    <p className="text-ui-sm text-foreground-subtlest">{intl.formatMessage({ id })}</p>
  );
  if (view.blocks.length === 0) return more("library.original.empty");
  return (
    <div className="flex flex-col gap-3 text-ui-base leading-relaxed text-foreground select-text">
      {view.hasMoreBefore ? more("library.original.moreBefore") : null}
      {view.blocks.map((block) => (
        <div
          key={block.anchor}
          aria-current={block.focused ? "true" : undefined}
          className={cn(
            "border-l-2 pl-3",
            block.focused
              ? "rounded-r-md border-primary bg-selected py-2 pr-2"
              : "border-transparent",
          )}
        >
          <OriginalBlock block={block} />
        </div>
      ))}
      {view.hasMoreAfter ? more("library.original.moreAfter") : null}
    </div>
  );
}

function OriginalBlock({ block }: { block: LibraryOriginalBlock }) {
  if (block.kind === "heading")
    return <h3 className="break-words font-semibold text-foreground">{block.text}</h3>;
  const rows = block.kind === "table" ? parseTableRows(block.text) : null;
  if (!rows) return <p className="whitespace-pre-wrap break-words">{block.text}</p>;
  const [head, ...body] = rows;
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-left text-ui-sm">
        <thead className="bg-surface">
          <tr>
            {head!.map((cell, index) => (
              <th key={index} className="px-2 py-1.5 font-medium whitespace-nowrap">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-border">
              {row.map((cell, index) => (
                <td key={index} className="min-w-20 px-2 py-1.5 align-top break-words">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SEPARATOR_ROW = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/u;

/** 解析器把表格写成 Markdown 表格；不是这种写法时返回 null，按普通文字显示。 */
function parseTableRows(text: string): string[][] | null {
  const lines = text.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length < 2 || !SEPARATOR_ROW.test(lines[1]!.trim())) return null;
  return lines
    .filter((_, index) => index !== 1)
    .map((line) =>
      line
        .trim()
        .replace(/^\||(?<!\\)\|$/gu, "")
        .split(/(?<!\\)\|/u)
        .map((cell) => cell.trim().replaceAll("\\|", "|")),
    );
}
