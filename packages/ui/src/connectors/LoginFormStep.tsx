import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { CircleAlertIcon } from "lucide-react";
import type { ConnectorIssueCode, ConnectorLoginStep } from "@mcode/shared";
import {
  TID_CONNECTIONS_LOGIN_FIELD,
  TID_CONNECTIONS_LOGIN_SUBMIT,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections } from "./connectionsController.js";
import { connectorIssueText, reportConnectorFailure } from "./connectorErrors.js";
import { useConnectorText } from "./connectorText.js";

/**
 * 需要用户填写的凭证。密码只存在这个组件的状态里，提交后清空；其他内容由 onKeep 留着，
 * 填错了再问一次时不用重新填地址和用户名。
 */
export function LoginFormStep({
  loginId,
  step,
  kept,
  onKeep,
}: {
  loginId: string;
  step: Extract<ConnectorLoginStep, { kind: "form" }>;
  kept: Readonly<Record<string, string>>;
  onKeep(values: Record<string, string>): void;
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { service } = useConnections();
  const id = useId();
  const [values, setValues] = useState<Readonly<Record<string, string>>>(kept);
  const [submitting, setSubmitting] = useState(false);
  const [issue, setIssue] = useState<ConnectorIssueCode | null>(null);
  const complete = step.fields.every((field) => !field.required || values[field.key]?.trim());
  const problem = step.problem ? text(step.problem) : null;
  const form = useRef<HTMLFormElement>(null);

  // 填错了再问一次时，光标直接放到要重新填的那一格。
  useEffect(() => {
    if (!problem || submitting) return;
    [...(form.current?.querySelectorAll("input") ?? [])].find((input) => !input.value)?.focus();
  }, [problem, submitting]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!complete || submitting) return;
    setSubmitting(true);
    setIssue(null);
    const plain = Object.fromEntries(
      step.fields
        .filter((field) => !field.secret)
        .map((field) => [field.key, values[field.key] ?? ""]),
    );
    onKeep(plain);
    try {
      await service.submitLogin({ loginId, kind: "form", values });
      setValues(plain);
    } catch (error) {
      setIssue(reportConnectorFailure("login-form", error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form ref={form} className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
      {problem ? (
        <p role="alert" className="flex items-start gap-2 text-ui-base text-destructive">
          <CircleAlertIcon className="mt-1 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words whitespace-pre-line">{problem}</span>
        </p>
      ) : null}
      {step.fields.map((field) => (
        <div key={field.key} className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-${field.key}`} className="text-ui-sm font-medium text-foreground">
            {text(field.title)}
            {field.required ? null : (
              <span className="font-normal text-foreground-subtle">
                {" "}
                {intl.formatMessage({ id: "connections.login.optionalField" })}
              </span>
            )}
          </label>
          <Input
            id={`${id}-${field.key}`}
            size="lg"
            type={field.secret ? "password" : "text"}
            autoComplete={field.secret ? "new-password" : "off"}
            spellCheck={false}
            value={values[field.key] ?? ""}
            disabled={submitting}
            className="compact-web:text-mobile-input-safe"
            data-testid={testId(TID_CONNECTIONS_LOGIN_FIELD, field.key)}
            onChange={(event) =>
              setValues((previous) => ({ ...previous, [field.key]: event.target.value }))
            }
          />
        </div>
      ))}
      {issue ? (
        <p role="alert" className="text-ui-sm text-destructive">
          {connectorIssueText(intl, issue)}
        </p>
      ) : null}
      <Button
        type="submit"
        size="lg"
        className="self-start"
        disabled={!complete || submitting}
        data-testid={TID_CONNECTIONS_LOGIN_SUBMIT}
      >
        {intl.formatMessage({ id: "connections.login.submit" })}
      </Button>
    </form>
  );
}
