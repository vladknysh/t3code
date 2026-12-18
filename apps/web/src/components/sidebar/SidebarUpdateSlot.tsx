import { SidebarMenuItem } from "../ui/sidebar";
import { ForkGateButton } from "./ForkGateButton";
import { SidebarAttentionCount } from "./SidebarAttentionCount";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { useForkGate } from "./useForkGate";

/**
 * The right end of the footer row: the status chip (working, needs you, done unread) with, on a
 * machine running Vlad's fork gate, the update shield at its front. The shield hides once this
 * machine runs the approved build; the stock update pill shows only where no gate runs.
 */
export function SidebarUpdateSlot({ showAttention }: { readonly showAttention: boolean }) {
  const gate = useForkGate();
  const { status } = gate;
  const gateOn = status !== null && status.state !== "off";
  const shield =
    gateOn && status.state !== "up-to-date" ? <ForkGateButton gate={{ ...gate, status }} /> : null;
  const alarm = status?.state === "blocked";
  return (
    <>
      {showAttention ? (
        <SidebarAttentionCount leading={shield} alarm={alarm} />
      ) : shield ? (
        <SidebarMenuItem className="ms-auto shrink-0">{shield}</SidebarMenuItem>
      ) : null}
      {gateOn ? null : <SidebarUpdatePill />}
    </>
  );
}
