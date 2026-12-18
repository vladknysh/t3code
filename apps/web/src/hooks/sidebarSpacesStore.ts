import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { ScopedProjectRef, ScopedThreadRef, SidebarSpaces } from "@t3tools/contracts";

import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { placeNewThread, resolveSpaceView, type SpaceView } from "../sidebarSpaces";
import { readProjects } from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { getClientSettings, persistClientSettingsPatch, useClientSettings } from "./useSettings";

export function readSidebarSpaces(): SidebarSpaces {
  return getClientSettings().sidebarSpaces;
}

export function useSidebarSpacesState(): SidebarSpaces {
  return useClientSettings((settings) => settings.sidebarSpaces);
}

/** Applies a rule from `sidebarSpaces.ts` to the stored Spaces; an unchanged result writes nothing. */
export function updateSidebarSpaces(update: (state: SidebarSpaces) => SidebarSpaces): void {
  const current = readSidebarSpaces();
  const next = update(current);
  if (next !== current) void persistClientSettingsPatch({ sidebarSpaces: next });
}

export function readSpaceView(): SpaceView {
  return resolveSpaceView(readSidebarSpaces(), useUiStateStore.getState().sidebarSpaceView);
}

/** The sidebar's logical key for a project: scratch projects share one, a repo spans environments. */
function readSidebarProjectKey(projectRef: ScopedProjectRef): string | null {
  const physicalKey = scopedProjectKey(projectRef);
  const group = buildSidebarProjectSnapshots({
    projects: readProjects(),
    settings: selectProjectGroupingSettings(getClientSettings()),
    groupScratchProjects: true,
    primaryEnvironmentId: null,
    resolveEnvironmentLabel: () => null,
  }).find((candidate) =>
    candidate.memberProjectRefs.some((ref) => scopedProjectKey(ref) === physicalKey),
  );
  return group?.projectKey ?? null;
}

/** A thread started from the sidebar joins the Space being looked at. */
export function placeNewThreadInSpaceView(
  threadRef: ScopedThreadRef,
  projectRef: ScopedProjectRef,
): void {
  const state = readSidebarSpaces();
  if (state.spaces.length === 0) return;
  updateSidebarSpaces((current) =>
    placeNewThread(current, readSpaceView(), {
      key: scopedThreadKey(threadRef),
      projectKey: readSidebarProjectKey(projectRef),
    }),
  );
}
