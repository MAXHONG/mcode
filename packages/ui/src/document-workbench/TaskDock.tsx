import type { AssistantCard, AssistantTask } from "@mcode/shared";
import type { ConnectorSignInRequest } from "@/connectors/index.js";
import { GrantCard, QuestionCard } from "./AskCards.js";
import { ExtraCard, NoVersionCard, RestoreCard } from "./ChoiceCards.js";
import { PlanCard } from "./PlanCard.js";
import { accountOf } from "./stoppedAccount.js";
import { StoppedCard } from "./StoppedCard.js";
import { TaskProgress } from "./TaskProgress.js";
import type { TaskActions } from "./useTaskActions.js";
import type { Ungranted } from "./useUngranted.js";
import { cardKeyOf } from "./workbenchMemory.js";

export interface TaskDockProps {
  task: AssistantTask;
  actions: TaskActions;
  /** 现在能替用户说话。 */
  canAsk: boolean;
  /** 把用户用名字提到的一篇也加进来，任务接着做。 */
  onAddDocument(document: { libraryId: string; title: string }): void;
  onApprovePlan(): void;
  onGrant(card: Extract<AssistantCard, { kind: "grant" }>): void;
  /** 有几篇还没有授权所以没读：补上授权，重新出计划。 */
  onReadUngranted(ungranted: Ungranted): void;
  /** 停住是因为少一项授权：补上就接着做。 */
  onGrantAndResume(request: ConnectorSignInRequest): void;
  onSignIn(request: ConnectorSignInRequest): void;
  onChooseModel(): void;
  onOpenThread(threadId: string): void;
  onOpenDocument(url: string): void;
  onReloadPage: (() => void) | null;
}

/** 还没做完的任务现在显示什么：等用户、正在做，或停住了。 */
export function TaskDock(props: TaskDockProps) {
  const { task, actions } = props;
  if (task.state === "waiting")
    return task.card ? <WaitingCard {...props} card={task.card} /> : null;
  if (task.state === "stopped") {
    if (!task.stop) return null;
    const account = accountOf(task);
    return (
      <StoppedCard
        task={task}
        stop={task.stop}
        actions={actions}
        account={account}
        onSignIn={account ? () => props.onSignIn(account) : null}
        onGrant={props.onGrantAndResume}
        onChooseModel={props.onChooseModel}
        onOpenDocument={props.onOpenDocument}
        onReloadPage={props.onReloadPage}
      />
    );
  }
  return <TaskProgress task={task} pending={actions.pending} onStop={() => actions.stop(task)} />;
}

function WaitingCard({
  task,
  card,
  actions,
  onApprovePlan,
  onGrant,
  onReadUngranted,
  onOpenThread,
  canAsk,
  onAddDocument,
}: TaskDockProps & { card: AssistantCard }) {
  const { pending } = actions;
  const onDecide = (accepted: readonly string[]) => actions.decide(task, card, accepted);
  // 换了一张卡片就是新的内容，展开和滚动的位置都重新开始。
  const key = cardKeyOf(card);
  switch (card.kind) {
    case "plan":
      return (
        <PlanCard
          key={key}
          task={task}
          card={card}
          pending={pending}
          onApprove={onApprovePlan}
          onDecline={() => onDecide([])}
          onGrant={onReadUngranted}
          onOpenThread={onOpenThread}
        />
      );
    case "extra":
      return (
        <ExtraCard
          key={key}
          task={task}
          card={card}
          pending={pending}
          onDecide={onDecide}
          onOpenThread={onOpenThread}
        />
      );
    case "no-version":
      return (
        <NoVersionCard key={key} task={task} card={card} pending={pending} onDecide={onDecide} />
      );
    case "restore":
      return (
        <RestoreCard key={key} task={task} card={card} pending={pending} onDecide={onDecide} />
      );
    case "question":
      return <QuestionCard key={key} card={card} canAdd={canAsk} onAdd={onAddDocument} />;
    case "grant":
      return (
        <GrantCard
          key={key}
          card={card}
          documents={task.documents}
          pending={pending}
          onGrant={() => onGrant(card)}
          onSkip={() => onDecide([])}
        />
      );
  }
}
