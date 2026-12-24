import { AssistantPaneView } from "./AssistantPaneView.js";
import type { DocumentAssistantPaneProps } from "./contract.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";

export function DocumentAssistantPane(props: DocumentAssistantPaneProps) {
  const { assistant } = useWorkbenchServices();
  return assistant ? <AssistantPaneView {...props} /> : null;
}
