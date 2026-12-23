import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import type { InboxAccountState } from "@mcode/shared";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";

/** Radix Select 不接受空字符串作为选项值。 */
const ANY = "__any__";

/** 按账号筛选或选账号；allowAny 为 false 时必须选一个。 */
export function InboxAccountSelect({
  value,
  accounts,
  allowAny,
  disabled,
  className,
  testId,
  onChange,
}: {
  value: string | null;
  accounts?: readonly InboxAccountState[];
  allowAny: boolean;
  disabled?: boolean;
  className?: string;
  testId?: string;
  onChange: (accountId: string | null) => void;
}) {
  const text = useInboxText();
  const { overview, productName } = useInboxPage();
  return (
    <Select
      value={value ?? (allowAny ? ANY : "")}
      disabled={disabled}
      onValueChange={(next) => onChange(next === ANY ? null : next)}
    >
      <SelectTrigger
        size="lg"
        className={className}
        aria-label={text("list.account")}
        data-testid={testId}
      >
        <SelectValue placeholder={text("list.pickAccount")} />
      </SelectTrigger>
      <SelectContent position="popper" align="end" className="max-w-72">
        {allowAny ? <SelectItem value={ANY}>{text("list.anyAccount")}</SelectItem> : null}
        {(accounts ?? overview.accounts).map((account) => (
          <SelectItem key={account.accountId} value={account.accountId}>
            {[productName(account.connectorId), account.organization ?? account.name]
              .filter(Boolean)
              .join(" · ")}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
