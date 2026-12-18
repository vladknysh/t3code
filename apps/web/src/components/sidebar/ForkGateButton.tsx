import type { ForkGateStatus } from "@t3tools/contracts";
import {
  ArrowUpCircleIcon,
  CheckIcon,
  LoaderCircleIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
  ShieldXIcon,
  XIcon,
} from "lucide-react";
import { T, useGT, Var } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarMenuItem } from "../ui/sidebar";
import type { ForkGate } from "./useForkGate";

const shortSha = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : "?");

/** Shield while a fork build is involved; the plain arrow once this machine runs the approved one. */
function GateIcon({ state }: { readonly state: ForkGateStatus["state"] }) {
  switch (state) {
    case "update-ready":
      return <ShieldCheckIcon className="text-success" />;
    case "blocked":
      return <ShieldXIcon className="text-destructive" />;
    case "verifying":
    case "syncing":
    case "awaiting-approval":
      return <ShieldQuestionIcon className="text-warning" />;
    default:
      return <ArrowUpCircleIcon />;
  }
}

/**
 * The update button on Vlad's fork. Machines install only a build an agent verified against the
 * newest official nightly and approved; the popover lists what that build passed.
 */
export function ForkGateButton({ gate }: { readonly gate: ForkGate & { status: ForkGateStatus } }) {
  const gt = useGT();
  const { status, action, runAction } = gate;
  const record = status.latestVerify;

  const headline: Record<ForkGateStatus["state"], string> = {
    off: "",
    "update-ready": gt`An approved fork build is ready to install`,
    blocked: gt`The newest fork build failed its checks`,
    verifying: gt`Checking a fork build`,
    syncing: gt`Installing the approved build`,
    "awaiting-approval": gt`A new build waits for checks and approval`,
    "up-to-date": gt`This machine runs the approved fork build`,
  };
  const actionLabel: Record<NonNullable<typeof action>, string> = {
    sync: gt`Install on all machines`,
    verify: gt`Check against newest nightly`,
    approve: gt`Approve this build`,
  };

  // The end of the failed check's output, so the reason shows without opening a log.
  const failedTail = record?.checks
    .find((check) => !check.ok)
    ?.tail?.split("\n")
    .filter(Boolean)
    .slice(-4)
    .join("\n");
  let checklist: ReactNode = null;
  if (record !== null) {
    checklist = (
      <ul className="flex flex-col gap-0.5">
        {record.checks.map((check) => (
          <li
            key={check.name}
            className={cn(
              "flex items-center gap-1.5",
              check.ok ? "text-success" : "text-destructive",
            )}
          >
            {check.ok ? <CheckIcon className="size-3.5" /> : <XIcon className="size-3.5" />}
            <span className="truncate">{check.name}</span>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <SidebarMenuItem data-sidebar-update="" className="ms-auto shrink-0">
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={headline[status.state]}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full bg-sidebar-control-surface text-sidebar-foreground outline-hidden ring-ring hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset [&_svg]:size-4.5"
            />
          }
        >
          <GateIcon state={status.state} />
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" padding="compact" width="sm">
          <div className="flex flex-col gap-2 text-xs">
            <div className="font-medium">{headline[status.state]}</div>
            {status.demo ? (
              <div className="text-warning">
                <T>Demo data. Buttons here run nothing.</T>
              </div>
            ) : null}
            {record !== null ? (
              <div className="text-muted-foreground">
                <T>
                  Build <Var>{shortSha(record.sha)}</Var> with nightly{" "}
                  <Var>{record.upstream?.tag ?? "none"}</Var>
                </T>
              </div>
            ) : (
              <div className="text-muted-foreground">
                <T>No build has been checked on this machine yet.</T>
              </div>
            )}
            {checklist}
            {failedTail ? (
              <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all text-muted-foreground">
                {failedTail}
              </pre>
            ) : null}
            {status.run !== null && status.run.finishedAt === undefined ? (
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <LoaderCircleIcon className="size-3.5" />
                <span>{status.run.step}</span>
              </div>
            ) : null}
            <div className="text-muted-foreground">
              <T>
                Running <Var>{shortSha(status.installed?.sha)}</Var>, approved{" "}
                <Var>{shortSha(status.approved)}</Var>
              </T>
            </div>
            {action !== null ? (
              <div className="flex justify-end">
                <Button
                  size="xs"
                  variant={action === "sync" ? "default" : "outline"}
                  onClick={() => void runAction()}
                >
                  {actionLabel[action]}
                </Button>
              </div>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
}
