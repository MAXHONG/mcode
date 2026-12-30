import type { PluginConnectorView } from "./pluginConnectorView.js";
import { usePluginText } from "./usePluginView.js";

/** 来自哪个插件、谁写的、从哪里装的。 */
export function PluginOrigin({ view }: { view: PluginConnectorView }) {
  const text = usePluginText();
  const parts = [
    `${view.pluginName} ${view.version}`,
    view.author ? text("meta.author", { name: view.author }) : text("meta.noAuthor"),
    view.marketplace ? text("meta.marketplace", { name: view.marketplace }) : text("meta.local"),
  ];
  return (
    <p className="text-ui-sm text-foreground-subtle wrap-anywhere">
      {parts.map((part, index) => (
        <span key={part}>
          {index > 0 ? " · " : null}
          <bdi>{part}</bdi>
        </span>
      ))}
    </p>
  );
}

/** 市场要求停用、版本不合适等的原因，插件或市场写的，按纯文本显示。 */
export function PluginReason({ view }: { view: PluginConnectorView }) {
  const text = usePluginText();
  if (!view.reason) return null;
  return (
    <p dir="auto" className="mt-0.5 text-ui-sm wrap-anywhere">
      {text("meta.reason", { reason: view.reason })}
    </p>
  );
}
