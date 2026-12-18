import { createFileRoute } from "@tanstack/react-router";

import { QuickListsSettingsPanel } from "../components/settings/QuickListsSettings";

function SettingsQuickListsRoute() {
  const { list } = Route.useSearch();
  return <QuickListsSettingsPanel {...(list ? { list } : {})} />;
}

export const Route = createFileRoute("/_chat/settings/quick-lists")({
  validateSearch: (search: Record<string, unknown>): { list?: string } =>
    typeof search.list === "string" ? { list: search.list } : {},
  component: SettingsQuickListsRoute,
});
