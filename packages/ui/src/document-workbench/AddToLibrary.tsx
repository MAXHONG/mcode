import { useEffect, useState } from "react";
import { PlusIcon } from "lucide-react";
import { LIBRARY_BROADCAST_CHANNEL } from "@mcode/services";
import { ConnectorError } from "@mcode/shared";
import { TID_ASSISTANT_ADD_TO_LIBRARY } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { subscribeServiceChanges } from "@/panel-kit/index.js";
import type { ReadyPage } from "./assistantPages.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { useWorkbenchErrorToast } from "./workbenchErrors.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 网页里的这一篇还没有登记：能照常处理，要不要登记由用户点。 */
export function AddToLibrary({
  document,
  onRegistered,
}: {
  document: ReadyPage["document"];
  /** 可能已经登记好了，请重新认一次。 */
  onRegistered(): void;
}) {
  const { text } = useWorkbenchText();
  const { connectors, broadcast } = useWorkbenchServices();
  const showError = useWorkbenchErrorToast();
  const [state, setState] = useState<"idle" | "adding" | "added">("idle");
  // 加进来之后由后台登记标题，登记好了资料库才会广播。
  useEffect(
    () =>
      broadcast
        ? subscribeServiceChanges(broadcast, LIBRARY_BROADCAST_CHANNEL, onRegistered, 1_000)
        : undefined,
    [broadcast, onRegistered],
  );
  if (!connectors) return null;

  const add = async () => {
    setState("adding");
    const { accountId, url } = document;
    try {
      const { items } = await connectors.browseSources({ accountId, kind: "link", url });
      // 同一个链接还可能给出它所在的知识库，这里只登记这一篇。
      const source = items.find((item) => item.kind === "document");
      if (!source) throw new ConnectorError("link-unsupported");
      if (!source.added) {
        const { remoteId, name } = source;
        await connectors.addSources({
          accountId,
          sources: [{ remoteId, name, url: source.url }],
          // 只登记标题：会把内容发给模型的整理，由用户在上面另外点。
          readPolicy: "listed",
        });
      }
      setState("added");
      onRegistered();
    } catch (error) {
      showError("add-to-library", error);
      setState("idle");
    }
  };

  return (
    <div className="mx-2 mb-2 flex shrink-0 flex-col gap-1.5 rounded-lg border border-border p-2.5">
      <p className="line-clamp-2 text-ui-base break-words text-foreground">{document.title}</p>
      <p className="text-ui-sm text-foreground-subtle" role="status">
        {text(state === "added" ? "rail.added" : "rail.unregistered")}
      </p>
      {state === "added" ? null : (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={state === "adding"}
          data-testid={TID_ASSISTANT_ADD_TO_LIBRARY}
          onClick={() => void add()}
        >
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          {text("rail.add")}
        </Button>
      )}
    </div>
  );
}
