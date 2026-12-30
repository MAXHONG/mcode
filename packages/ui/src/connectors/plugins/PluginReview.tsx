import { Children, useId, type ReactNode } from "react";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip, PanelNotice } from "@/panel-kit/index.js";
import { spaceLatin } from "../spaceLatin.js";
import type {
  PluginChangeView,
  PluginConnectorView,
  PluginHostView,
} from "./pluginConnectorView.js";
import { usePluginText, type PluginText } from "./usePluginView.js";

/** 决定之前要看的内容：变了什么、谁做的、能做什么、会连接哪里、登录信息放在哪里。 */
export function PluginReview({ view }: { view: PluginConnectorView }) {
  const text = usePluginText();
  const { marketplace, signature } = view;
  return (
    <>
      {view.change ? <ChangeNotice change={view.change} view={view} /> : null}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui-base">
        <Fact term={text("fact.author")}>
          <bdi>{view.author ?? text("fact.unknown")}</bdi>
        </Fact>
        <Fact term={text("fact.source")}>
          <bdi>
            {marketplace ? text("fact.marketplace", { name: marketplace }) : text("fact.local")}
          </bdi>
          <Note>{text(`signature.${signature}`)}</Note>
        </Fact>
        <Fact term={text("fact.plugin")}>
          <bdi>{`${view.pluginName} ${view.version}`}</bdi>
        </Fact>
        {view.checkMinutes ? (
          <Fact term={text("fact.checks")}>{checkInterval(text, view.checkMinutes)}</Fact>
        ) : null}
        <Fact term={text("fact.login")}>
          {text("login.stored")}
          <Note>{text("login.scope")}</Note>
        </Fact>
      </dl>
      <GrantSection view={view} />
      <HostSection hosts={view.hosts} />
    </>
  );
}

function checkInterval(text: PluginText, minutes: number): string {
  if (minutes === 60) return text("checks.hourly");
  return minutes % 60 === 0
    ? text("checks.hours", { count: String(minutes / 60) })
    : text("checks.minutes", { count: String(minutes) });
}

function ChangeNotice({ change, view }: { change: PluginChangeView; view: PluginConnectorView }) {
  const { intl } = useMcodeIntl();
  const text = usePluginText();
  const joined = (names: string[]) =>
    names.join(intl.formatMessage({ id: "common.listSeparator" }));
  const quoted = (name: string | null) => (name ? `“${name}”` : text("change.noAuthor"));
  const lines = [
    change.author
      ? text("change.author", {
          before: quoted(change.author.before),
          after: quoted(view.author),
        })
      : null,
    change.grants.length > 0 ? text("change.grants", { names: joined(change.grants) }) : null,
    change.hosts.length > 0
      ? text("change.hosts", {
          names: joined(change.hosts.map((host) => host.address ?? text("change.anyHost"))),
        })
      : null,
    change.search ? spaceLatin(text("change.search", { name: view.name })) : null,
    change.reason,
  ].filter((line) => line !== null);
  if (lines.length === 0) lines.push(text("change.files"));
  return (
    <PanelNotice tone="warning">
      <p>{text("change.title")}</p>
      <ul className="my-1 list-disc pl-4 wrap-anywhere">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>{text("change.unsure")}</p>
    </PanelNotice>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-foreground-subtle">{term}</dt>
      <dd className="min-w-0 text-foreground wrap-anywhere">{children}</dd>
    </>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-0.5 text-ui-sm text-foreground-subtle">{children}</p>;
}

function GrantSection({
  view: { name, grants, search, documentsReadOnly, messages, optionalGrants },
}: {
  view: PluginConnectorView;
}) {
  const text = usePluginText();
  const notes = [
    ...(documentsReadOnly ? [text("documents.readOnly")] : []),
    text(`messages.${messages}`),
    ...(optionalGrants && grants.length > 1 ? [text("grants.optional")] : []),
  ];
  return (
    <ReviewSection title={text("grants.title")} notes={notes}>
      {grants.map((grant) => (
        <Ability key={grant.id} title={grant.title} description={grant.description}>
          {grant.added ? <AddedChip /> : null}
          {grant.sends ? <PanelChip tone="warning">{text("grants.send")}</PanelChip> : null}
        </Ability>
      ))}
      {search ? (
        <Ability
          title={spaceLatin(text("search.title", { name }))}
          description={spaceLatin(text("search.description", { name }))}
        >
          {search.added ? <AddedChip /> : null}
        </Ability>
      ) : null}
    </ReviewSection>
  );
}

function Ability({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <li className="px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 text-ui-base font-medium text-foreground wrap-anywhere">
          <bdi>{title}</bdi>
        </span>
        {children}
      </div>
      <p dir="auto" className="mt-0.5 text-ui-sm text-foreground-subtle wrap-anywhere">
        {description}
      </p>
    </li>
  );
}

function HostSection({ hosts }: { hosts: PluginHostView[] }) {
  const text = usePluginText();
  return (
    <ReviewSection
      title={text("hosts.title")}
      notes={[text(hosts.length > 0 ? "hosts.declared" : "hosts.none")]}
    >
      {hosts.map((host) => (
        <li
          key={host.address ?? ""}
          className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2"
        >
          {host.address === null ? (
            <span className="text-ui-base text-foreground">{text("hosts.any")}</span>
          ) : (
            // 网址必须整段显示并按从左到右排，否则看不出真正的域名。
            <span dir="ltr" className="min-w-0 font-mono text-ui-sm break-all text-foreground">
              {host.address}
            </span>
          )}
          {host.added ? <AddedChip /> : null}
        </li>
      ))}
    </ReviewSection>
  );
}

function AddedChip() {
  return <PanelChip tone="warning">{usePluginText()("change.added")}</PanelChip>;
}

function ReviewSection({
  title,
  notes,
  children,
}: {
  title: string;
  notes: readonly string[];
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-1">
      <h3 id={titleId} className="text-ui-base font-medium text-foreground">
        {title}
      </h3>
      {notes.map((note) => (
        <p key={note} className="text-ui-sm text-foreground-subtle">
          {note}
        </p>
      ))}
      {Children.toArray(children).length > 0 ? (
        <ul className="mt-1 divide-y divide-border overflow-hidden rounded-xl border border-border">
          {children}
        </ul>
      ) : null}
    </section>
  );
}
