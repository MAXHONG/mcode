export const moduleDefinition = {
  id: "cli-default-marketplaces",
  requires: ["mcode-cli", "plugin-marketplace-signature"],
  provides: ["default-marketplace-state", "mcode-plugins-admission"],
} as const;
