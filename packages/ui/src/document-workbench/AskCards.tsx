import type { AssistantCard, AssistantDocument } from "@mcode/shared";
import {
  TID_ASSISTANT_ACCEPT,
  TID_ASSISTANT_ADD_DOCUMENT,
  TID_ASSISTANT_DECLINE,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  useConnectorAccountName,
  useConnectorGrantNames,
  useHasGrants,
} from "@/connectors/index.js";
import { CardShell } from "./CardShell.js";
import { useWorkbenchText } from "./workbenchText.js";

export function QuestionCard({
  card,
  canAdd,
  onAdd,
}: {
  card: Extract<AssistantCard, { kind: "question" }>;
  canAdd: boolean;
  onAdd(document: { libraryId: string; title: string }): void;
}) {
  const { text, title } = useWorkbenchText();
  return (
    <CardShell kind="question" title={text("question.title")}>
      <p className="text-ui-base break-words whitespace-pre-wrap text-foreground">{card.text}</p>
      {card.addable.length > 0 ? (
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          {card.addable.map((document) => (
            <Button
              key={document.libraryId}
              type="button"
              variant="outline"
              className="h-auto min-h-7 max-w-full text-left whitespace-normal"
              disabled={!canAdd}
              data-testid={TID_ASSISTANT_ADD_DOCUMENT}
              onClick={() => onAdd(document)}
            >
              {text("question.add", { title: title(document.title) })}
            </Button>
          ))}
        </div>
      ) : null}
      <p className="text-ui-sm text-foreground-subtle">{text("question.hint")}</p>
    </CardShell>
  );
}

/** 要读评论，或点名的几篇都读不了，因为没有授权。不授权也能接着做，只是不看。 */
export function GrantCard({
  card,
  documents,
  pending,
  onGrant,
  onSkip,
}: {
  card: Extract<AssistantCard, { kind: "grant" }>;
  documents: readonly AssistantDocument[];
  pending: boolean;
  onGrant(): void;
  onSkip(): void;
}) {
  const { text, list, documentTitle } = useWorkbenchText();
  const accountName = useConnectorAccountName();
  const grantNames = useConnectorGrantNames();
  const values = {
    grants: grantNames(card.connector, card.grants) ?? text("grant.comments"),
    account: accountName(card.accountId)?.full ?? "",
    titles: list((card.documents ?? []).map((number) => documentTitle(documents, number))),
  };
  const { connector: connectorId, accountId, grants } = card;
  const isHeld = useHasGrants()({ connectorId, accountId, grants });
  const words = (id: string) => text(card.documents ? `grant.read.${id}` : `grant.${id}`, values);
  return (
    <CardShell
      kind="grant"
      title={words("title")}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={pending}
            data-testid={TID_ASSISTANT_DECLINE}
            onClick={onSkip}
          >
            {words("skip")}
          </Button>
          {card.reviewing ? null : (
            <Button
              type="button"
              size="lg"
              disabled={pending}
              data-testid={TID_ASSISTANT_ACCEPT}
              onClick={onGrant}
            >
              {text(isHeld ? "stopped.resume" : "grant.accept")}
            </Button>
          )}
        </>
      }
    >
      <p className="text-ui-sm break-words text-foreground">
        {words(card.reviewing ? "reviewing" : "description")}
      </p>
    </CardShell>
  );
}
