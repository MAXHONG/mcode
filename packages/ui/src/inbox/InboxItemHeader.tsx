import { useState } from "react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ClockIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  ListPlusIcon,
  RotateCcwIcon,
  BellOffIcon,
} from "lucide-react";
import type { InboxCategory, InboxItem, InboxItemEdit } from "@mcode/shared";
import {
  TID_INBOX_ITEM_BACK,
  TID_INBOX_ITEM_CATEGORY,
  TID_INBOX_ITEM_DONE,
  TID_INBOX_ITEM_MENU,
  TID_INBOX_ITEM_SNOOZE,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { toast } from "@/components/ui/toast.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { useInboxFormats } from "./inboxFormat.js";
import { useInboxPage } from "./inboxContext.js";
import { isHttpsUrl } from "./plainText.js";
import { useOpenLink } from "./InboxPlainText.js";
import { CATEGORIES, useCategoryName, useConversationTitle, useInboxText } from "./inboxText.js";
import { snoozeTimes } from "./snoozeTimes.js";

/** 没有模型时只有两组，改分类也只在两组之间改。 */
const RULE_CATEGORIES: readonly InboxCategory[] = ["reply", "other"];

export function InboxItemHeader({
  item,
  onBack,
  onFinished,
  refresh,
}: {
  item: InboxItem;
  onBack: () => void;
  /** 处理完、稍后或不处理之后，接着看下一件。 */
  onFinished: (itemId: string) => void;
  refresh: () => Promise<void>;
}) {
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const formats = useInboxFormats();
  const page = useInboxPage();
  const { service, hasModel, remote, productName, accountOf } = page;
  const showError = useInboxErrorToast();
  const openLink = useOpenLink();
  const categoryName = useCategoryName(hasModel);
  const [busy, setBusy] = useState(false);
  const { conversation } = item;
  const product = productName(conversation.connectorId);
  const organization = accountOf(conversation.accountId)?.organization ?? null;
  const url = conversation.url && isHttpsUrl(conversation.url) ? conversation.url : null;
  const open = item.status === "open";

  const run = async (action: string, change: () => Promise<void>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      await change();
      await refresh();
      return true;
    } catch (error) {
      showError(action, error);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const edit = (change: InboxItemEdit) => run("item-edit", () => service.editItem(change));
  /** 点错了可以马上放回来。 */
  const finish = async (change: InboxItemEdit, message: string) => {
    if (!(await edit(change))) return;
    toast(message, {
      variant: "success",
      actionLabel: text("detail.undo"),
      onAction: () =>
        void service
          .editItem({ itemId: item.id, kind: "status", status: "open" })
          .catch((error: unknown) => showError("item-edit", error)),
    });
    onFinished(item.id);
  };
  const setMode = (mode: "followed" | "muted") =>
    run("conversation-edit", () =>
      service.editConversation({ conversationId: conversation.id, mode }),
    );

  const categories = hasModel ? CATEGORIES : RULE_CATEGORIES;
  const category =
    hasModel || categories.includes(item.category)
      ? item.category
      : item.category === "action"
        ? "reply"
        : "other";

  return (
    <header className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-3 @xl/inbox:px-6">
      <div className="flex items-start gap-1.5">
        <PanelIconButton
          label={text("detail.back")}
          icon={ArrowLeftIcon}
          className="-ml-1.5 @3xl/inbox:hidden"
          data-testid={TID_INBOX_ITEM_BACK}
          onClick={onBack}
        />
        <div className="min-w-0 flex-1">
          <h2 className="line-clamp-2 text-ui-lg font-semibold [overflow-wrap:anywhere] text-foreground">
            {titleOf(conversation)}
          </h2>
          <p className="truncate text-ui-sm text-foreground-subtle">
            {[product, text(`conversation.kind.${conversation.kind}`), organization]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <PanelIconButton
              label={text("detail.more")}
              icon={EllipsisIcon}
              data-testid={TID_INBOX_ITEM_MENU}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-52">
            {url ? (
              <DropdownMenuItem onSelect={() => openLink(url)}>
                <ExternalLinkIcon aria-hidden="true" />
                {text("detail.openIn", { product })}
              </DropdownMenuItem>
            ) : null}
            {item.status === "ignored" ? null : (
              <DropdownMenuItem
                onSelect={() =>
                  void finish(
                    { itemId: item.id, kind: "status", status: "ignored" },
                    text("detail.ignored"),
                  )
                }
              >
                <EyeOffIcon aria-hidden="true" />
                {text("detail.ignore")}
              </DropdownMenuItem>
            )}
            {remote ? null : (
              <>
                <DropdownMenuSeparator />
                {conversation.kind === "group" ? (
                  <DropdownMenuItem
                    onSelect={() =>
                      void setMode("followed").then(
                        (done) => done && toast(text("detail.followed"), { variant: "success" }),
                      )
                    }
                  >
                    <ListPlusIcon aria-hidden="true" />
                    {text("detail.follow")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onSelect={() =>
                    void setMode("muted").then(
                      (done) => done && toast(text("detail.muted"), { variant: "success" }),
                    )
                  }
                >
                  <BellOffIcon aria-hidden="true" />
                  {text("detail.mute")}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={category}
          disabled={busy}
          onValueChange={(value) =>
            void edit({ itemId: item.id, kind: "category", category: value as InboxCategory })
          }
        >
          <SelectTrigger
            size="lg"
            className="w-auto min-w-0"
            aria-label={text("detail.category")}
            data-testid={TID_INBOX_ITEM_CATEGORY}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {categories.map((value) => (
              <SelectItem key={value} value={value}>
                {categoryName(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {open ? (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={busy}
                  data-testid={TID_INBOX_ITEM_SNOOZE}
                >
                  <ClockIcon data-icon="inline-start" aria-hidden="true" />
                  {text("detail.snooze")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-52">
                <SnoozeOptions
                  onSelect={(until) =>
                    void finish(
                      { itemId: item.id, kind: "snooze", until },
                      text("detail.snoozed", { time: formats.moment(until) }),
                    )
                  }
                />
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              data-testid={TID_INBOX_ITEM_DONE}
              onClick={() =>
                void finish(
                  { itemId: item.id, kind: "status", status: "done" },
                  text("detail.finished"),
                )
              }
            >
              <CheckIcon data-icon="inline-start" aria-hidden="true" />
              {text("detail.done")}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              data-testid={TID_INBOX_ITEM_DONE}
              onClick={() => void edit({ itemId: item.id, kind: "status", status: "open" })}
            >
              <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
              {text("detail.reopen")}
            </Button>
            <span className="text-ui-sm text-foreground-subtle">
              {item.status === "snoozed" && item.snoozedUntil !== null
                ? text("list.snoozedUntil", { time: formats.moment(item.snoozedUntil) })
                : text(`status.${item.status}`)}
            </span>
          </>
        )}
      </div>
    </header>
  );
}

/** 菜单打开时才算时间：一件事开着放了很久，“1 小时后”也要从点开菜单的时候算起。 */
function SnoozeOptions({ onSelect }: { onSelect: (until: number) => void }) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const [times] = useState(() => snoozeTimes(Date.now()));
  return times.map(({ choice, until }) => (
    <DropdownMenuItem key={choice} onSelect={() => onSelect(until)}>
      <span className="flex-1">{text(`snooze.${choice}`)}</span>
      <span className="ml-4 tabular-nums text-foreground-subtle">{formats.clock(until)}</span>
    </DropdownMenuItem>
  ));
}
