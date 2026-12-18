import {
  EnvironmentId,
  NonNegativeInt,
  OrchestratorMcpFailure,
  ProjectIconOverride,
  ProjectId,
  SidebarSpaceDeleted,
  SidebarSpaceId,
  SidebarSpaceTarget,
  SidebarSpaceView,
  ThreadId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SidebarSpaces from "../../../sidebarSpaces.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PaneRelay from "../../../panes/PaneRelay.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    SidebarSpaces.SidebarSpacesService,
    SecureRandom.SecureRandom,
    PaneRelay.PaneRelay,
  ],
};

const SpaceName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80));

const SpaceListTool = Tool.make("t3_space_list", {
  ...shared,
  description:
    'This environment\'s sidebar Spaces, which apps show when it is the user\'s primary, in order: each with its projects here (`isDefault`: new threads of that project land in it) and the count of this environment\'s threads in it, plus the Inbox count. `onScreen` is what each open app window shows, the one the user used last first: its Space (`view`, or "inbox" or "all") and the threads open in its panes; empty when no window is open. `thisThread` is the Space this thread is in, which can differ from the one on screen. A Space only filters the sidebar and keeps its own panes.',
  success: Schema.Struct({
    environmentId: EnvironmentId,
    spaces: Schema.Array(
      Schema.Struct({
        id: SidebarSpaceId,
        name: Schema.String,
        color: Schema.String,
        icon: Schema.optional(ProjectIconOverride),
        projects: Schema.Array(
          Schema.Struct({ projectId: ProjectId, title: Schema.String, isDefault: Schema.Boolean }),
        ),
        threadCount: NonNegativeInt,
      }),
    ),
    inboxThreadCount: NonNegativeInt,
    onScreen: Schema.Array(
      Schema.Struct({ view: SidebarSpaceView, openThreadIds: Schema.Array(ThreadId) }),
    ),
    thisThread: Schema.optional(
      Schema.Struct({
        threadId: ThreadId,
        space: Schema.Union([SidebarSpaceId, Schema.Literal("inbox")]),
      }),
    ),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SpaceUpdateTool = Tool.make("t3_space_update", {
  ...shared,
  description:
    "Create one of this environment's Spaces (omit `spaceId`, give `name`), or change one: `name`, `color`, `icon` ({kind: \"lucide\", name, color} with any Lucide icon name, drawn in place of the color dot; null removes it), `position` (0 is first), or `delete: true`. Its threads then fall back to their project's Space or the Inbox; pass the returned `deleted` as `restore` to undo.",
  parameters: Schema.Struct({
    spaceId: Schema.optional(SidebarSpaceId),
    name: Schema.optional(SpaceName),
    color: Schema.optional(
      Schema.Literals(["blue", "violet", "pink", "red", "orange", "yellow", "green", "gray"]),
    ),
    icon: Schema.optional(Schema.NullOr(ProjectIconOverride)),
    position: Schema.optional(NonNegativeInt),
    delete: Schema.optional(Schema.Literal(true)),
    restore: Schema.optional(SidebarSpaceDeleted),
  }),
  success: Schema.Struct({
    spaceId: SidebarSpaceId,
    deleted: Schema.optional(SidebarSpaceDeleted),
  }),
}).annotate(Tool.Destructive, true);

const SpaceProjectsTool = Tool.make("t3_space_projects", {
  ...shared,
  description:
    "Add projects to one of this environment's Spaces, remove them, or make it their default (`setDefault` also adds them). A project's new threads land in its default Space; one in no Space lands in the Inbox.",
  parameters: Schema.Struct({
    spaceId: SidebarSpaceId,
    projectIds: Schema.Array(ProjectId).check(Schema.isMinLength(1)),
    action: Schema.Literals(["add", "remove", "setDefault"]),
  }),
  success: Schema.Struct({ spaceId: SidebarSpaceId }),
}).annotate(Tool.Destructive, true);

const SpaceMoveThreadsTool = Tool.make("t3_space_move_threads", {
  ...shared,
  description:
    "Move threads to one of this environment's Spaces, to the Inbox, or \"inherit\" to follow their parent's or project's Space again. Omit `threadIds` for this thread.",
  parameters: Schema.Struct({
    threadIds: Schema.optional(Schema.Array(ThreadId).check(Schema.isMinLength(1))),
    to: SidebarSpaceTarget,
  }),
  success: Schema.Struct({ moved: NonNegativeInt }),
}).annotate(Tool.Destructive, true);

const SpaceSwitchTool = Tool.make("t3_space_switch", {
  ...shared,
  description:
    'Show one of this environment\'s Spaces, the Inbox, or "all" (Spaces ignored) in the sidebar of its open apps, only when the user asks. Changes only the view: the open thread and the project and environment filters stay.',
  parameters: Schema.Struct({ to: SidebarSpaceView }),
  success: Schema.Struct({ to: SidebarSpaceView }),
}).annotate(Tool.Destructive, false);

export const SpaceToolkit = Toolkit.make(
  SpaceListTool,
  SpaceUpdateTool,
  SpaceProjectsTool,
  SpaceMoveThreadsTool,
  SpaceSwitchTool,
);
