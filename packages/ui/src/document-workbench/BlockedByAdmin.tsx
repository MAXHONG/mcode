import { AdminRequest } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useWorkbenchText } from "./workbenchText.js";

/**
 * 公司没有放行读文档：写明找谁，产品有固定步骤的再给一段能转发给管理员的话。到此为止，不教用户绕开公司的决定。
 * 登录设置里的那一段只讲收发消息，不能用在这里。
 */
export function BlockedByAdmin({ connector }: { connector: string | null }) {
  const { intl } = useMcodeIntl();
  const { text } = useWorkbenchText();
  const id = `documentAssistant.admin.message.${connector}`;
  const message = intl.formatMessage({ id });
  return (
    <>
      {text("page.reason.blocked-by-admin")}
      {message === id ? null : (
        <AdminRequest message={message} effective={text("admin.effective")} />
      )}
    </>
  );
}
