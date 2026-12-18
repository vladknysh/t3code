import { OrchestratorMcpFailure, QuickList, QuickListId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as QuickLists from "../../../quickLists.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    QuickLists.QuickListService,
    ThreadCommandExecutor.ThreadCommandExecutor,
  ],
};

const Shortcut = Schema.NullOr(Schema.String).annotate({
  description: "keybindings.json form, such as `mod+shift+m`.",
});

const QuickListEntry = Schema.Struct({ list: QuickList, shortcut: Shortcut });

/**
 * The list as agents send it: plain strings, so the advertised schema stays small instead of
 * spelling out every keybinding command. The handler decodes it with the real `QuickList`.
 */
const QuickListToolInput = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  items: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["command", "action", "prompt", "separator"]),
      command: Schema.optionalKey(Schema.String),
      action: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
    }),
  ),
});

const QuickListsReadTool = Tool.make("t3_quick_lists_read", {
  ...shared,
  description:
    "Read T3 Code's quick lists: the user's own menus of commands, ⌘K actions and prompts, each opened by a shortcut. To run a prompt item, send its text with `t3_thread_send`.",
  success: Schema.Struct({ quickLists: Schema.Array(QuickListEntry) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const QuickListSaveTool = Tool.make("t3_quick_list_save", {
  ...shared,
  description:
    "Create a quick list, or replace the one with the same slug `id`, only when the user asks. Item kinds: `command` with `command` (a keybindings.json command id), `action` with `action` and `title` (a ⌘K action id such as `restart-agent-session`), `prompt` with `title` and `text` (fills the composer), `separator`. `shortcut` binds the list; `null` unbinds it; omit to keep it.",
  parameters: Schema.Struct({
    list: QuickListToolInput,
    shortcut: Schema.optionalKey(Shortcut),
  }),
  success: QuickListEntry,
}).annotate(Tool.Destructive, true);

const QuickListDeleteTool = Tool.make("t3_quick_list_delete", {
  ...shared,
  description: "Delete a quick list and its shortcut, only when the user asks.",
  parameters: Schema.Struct({ id: QuickListId }),
  success: Schema.Struct({ deleted: QuickListId }),
}).annotate(Tool.Destructive, true);

export const QuickListsToolkit = Toolkit.make(
  QuickListsReadTool,
  QuickListSaveTool,
  QuickListDeleteTool,
);
