import {
  type QuickList,
  type QuickListId,
  MAX_QUICK_LISTS,
  quickListOpenCommand,
} from "@t3tools/contracts";
import { formatKeybindingShortcut, parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { Keybindings } from "./keybindings.ts";
import * as ServerSettings from "./serverSettings.ts";

/** A quick list with the shortcut that opens it, if one is bound. */
export interface QuickListEntry {
  readonly list: QuickList;
  readonly shortcut: string | null;
}

/** Why a quick list change was refused or not saved. */
export class QuickListError extends Schema.TaggedError<QuickListError>()("QuickListError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

/**
 * Creates, edits and deletes the environment's quick lists (`settings.json` → `quickLists`) and
 * keeps each list's opening shortcut in keybindings.json. The MCP tools call these methods; the
 * Settings page writes the same two files through the settings and keybinding RPCs.
 */
export class QuickListService extends Context.Service<
  QuickListService,
  {
    readonly list: Effect.Effect<ReadonlyArray<QuickListEntry>, QuickListError>;
    /**
     * Adds the list, or replaces the one with the same id. `shortcut` binds `quickList.<id>.open`
     * (`mod+shift+m`), `null` unbinds it, and leaving it out keeps the current binding.
     */
    readonly save: (input: {
      readonly list: QuickList;
      readonly shortcut?: string | null | undefined;
    }) => Effect.Effect<QuickListEntry, QuickListError>;
    /** Removes the list and its shortcut. */
    readonly remove: (id: QuickListId) => Effect.Effect<void, QuickListError>;
  }
>()("t3/quickLists/QuickListService") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const keybindings = yield* Keybindings;
  // Settings writes take their own lock, so read-modify-write of the list array is serialized here.
  const writes = yield* Semaphore.make(1);

  const failWith = (message: string) => (cause: unknown) => new QuickListError({ message, cause });

  /** The unconditional rules bound to a list's command, newest last. */
  const rulesFor = (id: QuickListId) =>
    keybindings.loadConfigState.pipe(
      Effect.map(({ keybindings: rules }) =>
        rules
          .filter((rule) => rule.command === quickListOpenCommand(id) && !rule.whenAst)
          .map((rule) => ({ key: formatKeybindingShortcut(rule.shortcut), command: rule.command })),
      ),
      Effect.mapError(failWith("Could not read keybindings.json.")),
    );

  const shortcutFor = (id: QuickListId) =>
    rulesFor(id).pipe(Effect.map((rules) => rules.at(-1)?.key ?? null));

  const list: QuickListService["Service"]["list"] = Effect.gen(function* () {
    const { quickLists } = yield* settings.getSettings.pipe(
      Effect.mapError(failWith("Could not read settings.")),
    );
    return yield* Effect.forEach(quickLists, (entry) =>
      shortcutFor(entry.id).pipe(Effect.map((shortcut) => ({ list: entry, shortcut }))),
    );
  });

  const bind = Effect.fn("QuickListService.bind")(function* (
    id: QuickListId,
    shortcut: string | null,
  ) {
    const existing = yield* rulesFor(id);
    if (shortcut === null) {
      yield* Effect.forEach(existing, (rule) => keybindings.removeKeybindingRule(rule), {
        discard: true,
      }).pipe(Effect.mapError(failWith("Could not remove the shortcut.")));
      return;
    }
    const previous = existing.at(-1);
    yield* keybindings
      .upsertKeybindingRule({
        key: shortcut,
        command: quickListOpenCommand(id),
        ...(previous ? { replace: previous } : {}),
      })
      .pipe(Effect.mapError(failWith("Could not save the shortcut.")));
  });

  const save: QuickListService["Service"]["save"] = Effect.fn("QuickListService.save")(function* ({
    list: next,
    shortcut,
  }) {
    // Checked first, so a bad shortcut leaves the list unsaved too.
    if (typeof shortcut === "string" && parseKeybindingShortcut(shortcut) === null) {
      return yield* new QuickListError({
        message: `"${shortcut}" is not a shortcut. Use keybindings.json form, such as mod+shift+m.`,
      });
    }
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(failWith("Could not read settings.")),
    );
    const index = current.quickLists.findIndex((entry) => entry.id === next.id);
    if (index === -1 && current.quickLists.length >= MAX_QUICK_LISTS) {
      return yield* new QuickListError({ message: `At most ${MAX_QUICK_LISTS} quick lists fit.` });
    }
    const quickLists =
      index === -1
        ? [...current.quickLists, next]
        : current.quickLists.map((entry, at) => (at === index ? next : entry));
    yield* settings
      .updateSettings({ quickLists })
      .pipe(Effect.mapError(failWith("Could not save settings.")));
    if (shortcut !== undefined) yield* bind(next.id, shortcut);
    return { list: next, shortcut: yield* shortcutFor(next.id) };
  });

  const remove: QuickListService["Service"]["remove"] = Effect.fn("QuickListService.remove")(
    function* (id) {
      const current = yield* settings.getSettings.pipe(
        Effect.mapError(failWith("Could not read settings.")),
      );
      yield* settings
        .updateSettings({ quickLists: current.quickLists.filter((entry) => entry.id !== id) })
        .pipe(Effect.mapError(failWith("Could not save settings.")));
      yield* bind(id, null);
    },
  );

  return {
    list,
    save: (input) => writes.withPermits(1)(save(input)),
    remove: (id) => writes.withPermits(1)(remove(id)),
  } satisfies QuickListService["Service"];
});

export const layer = Layer.effect(QuickListService, make);
