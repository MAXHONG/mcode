import { useCallback, useMemo } from "react";
import { MCODE_AGENT_PROVIDER, type LibraryModelRef } from "@mcode/shared";
import { useModelSelectionServiceView } from "@/hooks/useModelSelectionView.js";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { encodeCustomModelValue } from "@/lib/mcodeCustomModelValue.js";
import { buildRegistryModelSelectGroups } from "@/lib/modelSelectionGroups.js";
import { formatProviderModelLabel } from "@/v4/composer/modelTriggerDisplay.js";

/** 资料库可选的模型：本机已配置的全部模型，与新任务用同一份清单。 */
export function useLibraryModelChoices(enabled: boolean) {
  const { intl } = useMcodeIntl();
  const services = useOptionalBaseWorkspaceServices();
  const { state, reload } = useModelSelectionServiceView(services?.modelSelectionService, enabled);
  const view = state.status === "ready" ? state.view : null;

  const groups = useMemo(() => {
    if (!view) return [];
    const label = (id: string) => intl.formatMessage({ id: `settings.modelProvider.${id}` });
    return buildRegistryModelSelectGroups(MCODE_AGENT_PROVIDER, view, {
      apiKeyLabel: label("apiKey"),
      apiKeyBadgeLabel: label("connectionMode.apiKeyBadge"),
      codingPlanLabel: label("connectionMode.codingPlan"),
      codingPlanBadgeLabel: label("connectionMode.codingPlanBadge"),
      startPlanLabel: label("connectionMode.startPlan"),
      startPlanBadgeLabel: label("connectionMode.startPlanBadge"),
      teamPlanBadgeLabel: label("connectionMode.teamPlanBadge"),
      teamPlanFallbackLabel: label("connectionMode.teamPlan"),
    });
  }, [intl, view]);

  const describe = useCallback(
    (model: LibraryModelRef) => {
      const value = encodeCustomModelValue(model.providerId, model.modelId);
      const provider = view?.providers.find((item) => item.providerId === model.providerId);
      return {
        value,
        label: formatProviderModelLabel(
          model.providerId,
          provider?.providerName ?? undefined,
          model.modelId,
        ),
        /** 清单读好了却没有它：模型已删除或停用。 */
        missing:
          view !== null &&
          !groups.some((group) => group.items.some((item) => item.value === value)),
      };
    },
    [groups, view],
  );

  return {
    status:
      state.status === "ready"
        ? ("ready" as const)
        : state.status === "loading"
          ? "loading"
          : "failed",
    groups,
    describe,
    reload,
  };
}
