import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { KeybindingCommand, QuickListId } from "./keybindings.ts";

export const MAX_QUICK_LISTS = 32;
const MAX_QUICK_LIST_ITEMS = 50;
const MAX_QUICK_LIST_TITLE_LENGTH = 64;
const MAX_QUICK_LIST_DESCRIPTION_LENGTH = 200;
const MAX_QUICK_LIST_PROMPT_LENGTH = 10_000;

const QuickListTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_QUICK_LIST_TITLE_LENGTH));

/** Runs a keybinding command, the same as pressing its shortcut. */
export const QuickListCommandItem = Schema.Struct({
  kind: Schema.Literal("command"),
  command: KeybindingCommand,
});

/**
 * Runs a command palette action that has no keybinding command, such as "Restart agent session".
 * `action` is the palette row id without its `action:` prefix; `title` is shown when this window
 * does not offer that action right now.
 */
export const QuickListActionItem = Schema.Struct({
  kind: Schema.Literal("action"),
  action: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_QUICK_LIST_TITLE_LENGTH)),
  title: QuickListTitle,
});

/** Puts `text` in the composer; sending it stays the user's second keypress. */
export const QuickListPromptItem = Schema.Struct({
  kind: Schema.Literal("prompt"),
  title: QuickListTitle,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_QUICK_LIST_PROMPT_LENGTH)),
});

export const QuickListSeparatorItem = Schema.Struct({
  kind: Schema.Literal("separator"),
});

export const QuickListItem = Schema.Union([
  QuickListCommandItem,
  QuickListActionItem,
  QuickListPromptItem,
  QuickListSeparatorItem,
]);
export type QuickListItem = typeof QuickListItem.Type;

/** A user-defined menu of commands, palette actions and prompts, opened by `quickList.<id>.open`. */
export const QuickList = Schema.Struct({
  id: QuickListId,
  title: QuickListTitle,
  description: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_QUICK_LIST_DESCRIPTION_LENGTH)),
  ),
  items: Schema.Array(QuickListItem).check(Schema.isMaxLength(MAX_QUICK_LIST_ITEMS)),
});
export type QuickList = typeof QuickList.Type;

export const QuickLists = Schema.Array(QuickList).check(Schema.isMaxLength(MAX_QUICK_LISTS));
export type QuickLists = typeof QuickLists.Type;

export function quickListOpenCommand(id: QuickListId): KeybindingCommand {
  return `quickList.${id}.open`;
}

const isQuickListId = Schema.is(QuickListId);
const QUICK_LIST_PREFIX = "quickList.";
const QUICK_LIST_SUFFIX = ".open";

/** The list id in a `quickList.<id>.open` command, or null for any other command. */
export function quickListIdFromCommand(command: string): QuickListId | null {
  if (!command.startsWith(QUICK_LIST_PREFIX) || !command.endsWith(QUICK_LIST_SUFFIX)) return null;
  const id = command.slice(QUICK_LIST_PREFIX.length, -QUICK_LIST_SUFFIX.length);
  return isQuickListId(id) ? id : null;
}
