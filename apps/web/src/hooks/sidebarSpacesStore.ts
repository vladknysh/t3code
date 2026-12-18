import { useAtomValue } from "@effect/atom-react";
import { scopedProjectKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_SIDEBAR_SPACES,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type SidebarSpaces,
  type SidebarSpacesOperation,
  type SidebarSpacesUpdateResult,
  type SidebarSpaceViewRequest,
} from "@t3tools/contracts";
import {
  applySidebarSpacesOperation,
  localSpacesMigration,
  resolveSpaceView,
  type SpaceView,
} from "@t3tools/shared/sidebarSpaces";
import { Atom } from "effect/reactivity";
import { getMessages, msg } from "gt-react";
import { create } from "zustand";

import { toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { buildSidebarProjectSnapshots } from "../sidebarProjectGrouping";
import { readProjects } from "../state/entities";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { serverEnvironment } from "../state/server";
import { useUiStateStore } from "../uiStateStore";
import {
  getClientSettings,
  isClientSettingsHydrated,
  persistClientSettingsPatch,
  PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE,
  subscribeClientSettingsHydration,
} from "./useSettings";

/**
 * Spaces live in the primary environment's server settings, so every client of it sees the same
 * ones. Changes go to the server as operations; until its new state arrives, each pending one is
 * applied on top here, so the sidebar answers at once on a slow link.
 */
const serverSpacesAtom = Atom.make((get): SidebarSpaces | null => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return null;
  return get(serverEnvironment.settingsValueAtom(environmentId))?.sidebarSpaces ?? null;
}).pipe(Atom.withLabel("web-sidebar-spaces"));

const viewRequestAtom = Atom.make((get): SidebarSpaceViewRequest | null => {
  const environmentId = get(primaryEnvironmentIdAtom);
  if (environmentId === null) return null;
  return get(serverEnvironment.settingsValueAtom(environmentId))?.sidebarSpaceViewRequest ?? null;
}).pipe(Atom.withLabel("web-sidebar-space-view-request"));

interface PendingChange {
  readonly id: number;
  readonly operation: SidebarSpacesOperation;
  /** When the server accepted it; the change stays applied here until its state shows it. */
  readonly savedAt: number | null;
}

const usePendingChanges = create<{ readonly pending: readonly PendingChange[] }>(() => ({
  pending: [],
}));

// A saved change whose result never shows (another window undid it meanwhile) stops applying.
const SAVED_CHANGE_TTL_MS = 5_000;
let nextChangeId = 0;

function withPending(server: SidebarSpaces, pending: readonly PendingChange[]): SidebarSpaces {
  return pending.reduce(
    (state, change) => applySidebarSpacesOperation(state, change.operation).state,
    server,
  );
}

export function readSidebarSpaces(): SidebarSpaces {
  return withPending(
    appAtomRegistry.get(serverSpacesAtom) ?? EMPTY_SIDEBAR_SPACES,
    usePendingChanges.getState().pending,
  );
}

export function useSidebarSpacesState(): SidebarSpaces {
  const server = useAtomValue(serverSpacesAtom);
  const pending = usePendingChanges((store) => store.pending);
  return withPending(server ?? EMPTY_SIDEBAR_SPACES, pending);
}

export function useSidebarSpaceViewRequest(): SidebarSpaceViewRequest | null {
  return useAtomValue(viewRequestAtom);
}

/** Drops saved changes the server's state already shows. Rules return their input when so. */
function dropSavedChanges(): void {
  const server = appAtomRegistry.get(serverSpacesAtom) ?? EMPTY_SIDEBAR_SPACES;
  const now = Date.now();
  const { pending } = usePendingChanges.getState();
  const kept = pending.filter(
    (change) =>
      change.savedAt === null ||
      (now - change.savedAt < SAVED_CHANGE_TTL_MS &&
        applySidebarSpacesOperation(server, change.operation).state !== server),
  );
  if (kept.length !== pending.length) usePendingChanges.setState({ pending: kept });
}

/**
 * Sends one change to the server. Resolves to its result, or null when it was not saved, which a
 * toast has already said.
 */
export async function changeSidebarSpaces(
  operation: SidebarSpacesOperation,
): Promise<SidebarSpacesUpdateResult | null> {
  const environmentId = appAtomRegistry.get(primaryEnvironmentIdAtom);
  if (environmentId === null) {
    const m = await getMessages();
    toastManager.add({
      type: "warning",
      title: m(msg("Spaces not saved")),
      description: m(PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE),
    });
    return null;
  }
  const current = readSidebarSpaces();
  if (applySidebarSpacesOperation(current, operation).state === current) return {};
  const id = nextChangeId++;
  usePendingChanges.setState(({ pending }) => ({
    pending: [...pending, { id, operation, savedAt: null }],
  }));
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.updateSidebarSpaces,
    { environmentId, input: operation },
    { reportFailure: false },
  );
  if (result._tag === "Failure") {
    usePendingChanges.setState(({ pending }) => ({
      pending: pending.filter((change) => change.id !== id),
    }));
    const m = await getMessages();
    toastManager.add({
      type: "error",
      title: m(msg("Spaces not saved")),
      description: m(msg("The server did not take the change. Try again once it is reachable.")),
    });
    return null;
  }
  usePendingChanges.setState(({ pending }) => ({
    pending: pending.map((change) =>
      change.id === id ? { ...change, savedAt: Date.now() } : change,
    ),
  }));
  dropSavedChanges();
  setTimeout(dropSavedChanges, SAVED_CHANGE_TTL_MS);
  return result.value;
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
  if (readSidebarSpaces().spaces.length === 0) return;
  void changeSidebarSpaces({
    _tag: "placeNewThread",
    view: readSpaceView(),
    thread: { key: scopedThreadKey(threadRef), projectKey: readSidebarProjectKey(projectRef) },
  });
}

let migrating = false;

/** Spaces from before the server held them move there once; then this client's copy is cleared. */
function migrateLocalSpaces(): void {
  if (migrating || !isClientSettingsHydrated()) return;
  const local = getClientSettings().sidebarSpaces;
  const step = localSpacesMigration(local, appAtomRegistry.get(serverSpacesAtom));
  if (step === "wait" || step === "done") return;
  migrating = true;
  void (async () => {
    const imported =
      step === "import" ? await changeSidebarSpaces({ _tag: "importLocal", state: local }) : {};
    if (imported !== null)
      await persistClientSettingsPatch({ sidebarSpaces: EMPTY_SIDEBAR_SPACES });
    migrating = false;
  })();
}

/** Starts the one-time move of local Spaces and the cleanup of changes the server has applied. */
export function startSidebarSpacesSync(): () => void {
  const sync = () => {
    dropSavedChanges();
    migrateLocalSpaces();
  };
  const unsubscribes = [
    appAtomRegistry.subscribe(serverSpacesAtom, sync),
    subscribeClientSettingsHydration(migrateLocalSpaces),
  ];
  sync();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
