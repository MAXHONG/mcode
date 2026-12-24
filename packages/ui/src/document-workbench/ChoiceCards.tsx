import type { ReactNode } from "react";
import type { AssistantCard, AssistantTask } from "@mcode/shared";
import {
  TID_ASSISTANT_ACCEPT,
  TID_ASSISTANT_CHOICE,
  TID_ASSISTANT_DECLINE,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { CardShell } from "./CardShell.js";
import { PlanItemView } from "./PlanItemView.js";
import { PlanNotices, StartNotices } from "./PlanNotices.js";
import { useTicks } from "./workbenchMemory.js";
import { useWorkbenchText } from "./workbenchText.js";

type CardOf<Kind extends AssistantCard["kind"]> = Extract<AssistantCard, { kind: Kind }>;

interface ChoiceCardProps<Kind extends AssistantCard["kind"]> {
  task: AssistantTask;
  card: CardOf<Kind>;
  pending: boolean;
  onDecide(accepted: readonly string[]): void;
}

/** 只做勾选的：默认都不勾，一个没勾时不能点。 */
function ChoiceCard({
  card,
  title,
  ids,
  accept,
  decline,
  destructive = false,
  pending,
  onDecide,
  children,
}: {
  card: AssistantCard;
  title: string;
  ids: readonly string[];
  /** 文案 id，会带上勾了几项。 */
  accept: string;
  decline: string;
  destructive?: boolean;
  pending: boolean;
  onDecide(accepted: readonly string[]): void;
  children(ticked: readonly string[], setTicked: (id: string, on: boolean) => void): ReactNode;
}) {
  const { text } = useWorkbenchText();
  const [ticked, setTicked] = useTicks(card);
  const accepted = ids.filter((id) => ticked.includes(id));
  return (
    <CardShell
      kind={card.kind}
      title={title}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={pending}
            data-testid={TID_ASSISTANT_DECLINE}
            onClick={() => onDecide([])}
          >
            {text(decline)}
          </Button>
          <Button
            type="button"
            size="lg"
            variant={destructive ? "destructive" : "default"}
            disabled={pending || accepted.length === 0}
            data-testid={TID_ASSISTANT_ACCEPT}
            onClick={() => onDecide(accepted)}
          >
            {text(accept)}
          </Button>
        </>
      }
    >
      {children(ticked, setTicked)}
    </CardShell>
  );
}

function DocumentChoice({
  id,
  title,
  detail,
  warning,
  checked,
  onChange,
}: {
  id: string;
  title: string;
  detail?: string;
  warning?: string | null;
  checked: boolean;
  onChange(on: boolean): void;
}) {
  return (
    <label className="-mx-1.5 flex cursor-pointer items-start gap-2 rounded-lg px-1.5 py-1 hover:bg-hover">
      <Checkbox
        className="mt-1"
        checked={checked}
        data-testid={testId(TID_ASSISTANT_CHOICE, id)}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-ui-sm">
        <span className="text-ui-base font-medium break-words text-foreground">{title}</span>
        {detail ? <span className="text-foreground-subtle">{detail}</span> : null}
        {warning ? <span className="text-warning-surface-foreground">{warning}</span> : null}
      </span>
    </label>
  );
}

/** 计划以外的，或要单独打勾的，做到最后一起问。 */
export function ExtraCard({
  task,
  card,
  pending,
  onDecide,
  onOpenThread,
}: ChoiceCardProps<"extra"> & { onOpenThread(threadId: string): void }) {
  const { text, documentTitle } = useWorkbenchText();
  return (
    <ChoiceCard
      card={card}
      title={text("extra.title")}
      ids={card.items.map((item) => item.id)}
      accept="extra.accept"
      decline="extra.decline"
      pending={pending}
      onDecide={onDecide}
    >
      {(ticked, setTicked) => (
        <>
          <p className="text-ui-sm text-foreground-subtle">{text("extra.description")}</p>
          <ul className="flex min-w-0 flex-col gap-3">
            {card.items.map((item) => (
              <li key={item.id} className="min-w-0">
                <PlanItemView
                  item={item}
                  alone={card.items.length === 1}
                  documentTitle={documentTitle(task.documents, item.document)}
                  ticked={ticked.includes(item.id)}
                  onTick={(on) => setTicked(item.id, on)}
                />
              </li>
            ))}
          </ul>
          <PlanNotices notices={card.notices} documents={task.documents} sources={[]} />
          <StartNotices
            notices={card.notices}
            documents={task.documents}
            onGrant={null}
            onOpenThread={onOpenThread}
          />
        </>
      )}
    </ChoiceCard>
  );
}

/** 有几篇没存下历史版本，还要不要改。 */
export function NoVersionCard({ task, card, pending, onDecide }: ChoiceCardProps<"no-version">) {
  const { text, documentTitle } = useWorkbenchText();
  return (
    <ChoiceCard
      card={card}
      title={text("noVersion.title")}
      ids={card.documents.map((item) => item.id)}
      accept="noVersion.accept"
      decline="noVersion.decline"
      pending={pending}
      onDecide={onDecide}
    >
      {(ticked, setTicked) => (
        <>
          <p className="text-ui-sm text-foreground">{text("noVersion.description")}</p>
          {card.documents.map((item) => (
            <DocumentChoice
              key={item.id}
              id={item.id}
              title={documentTitle(task.documents, item.document)}
              checked={ticked.includes(item.id)}
              onChange={(on) => setTicked(item.id, on)}
            />
          ))}
        </>
      )}
    </ChoiceCard>
  );
}

/** 整篇退回之前：写明回到什么时候，之后别人的修改会不会一起没掉。 */
export function RestoreCard({ task, card, pending, onDecide }: ChoiceCardProps<"restore">) {
  const { text, moment, documentTitle } = useWorkbenchText();
  return (
    <ChoiceCard
      card={card}
      title={text("restore.title")}
      ids={card.documents.map((item) => item.id)}
      accept="restore.accept"
      decline="restore.decline"
      destructive
      pending={pending}
      onDecide={onDecide}
    >
      {(ticked, setTicked) => (
        <>
          {card.again ? (
            <p className="text-ui-sm text-warning-surface-foreground" role="status">
              {text("restore.again")}
            </p>
          ) : null}
          <p className="text-ui-sm text-foreground">{text("restore.description")}</p>
          {card.documents.map((item) => (
            <DocumentChoice
              key={item.id}
              id={item.id}
              title={documentTitle(task.documents, item.document)}
              detail={text("restore.detail", { time: moment(item.savedAt) })}
              warning={
                item.others === false
                  ? null
                  : text(item.others ? "restore.others" : "restore.maybeOthers")
              }
              checked={ticked.includes(item.id)}
              onChange={(on) => setTicked(item.id, on)}
            />
          ))}
        </>
      )}
    </ChoiceCard>
  );
}
