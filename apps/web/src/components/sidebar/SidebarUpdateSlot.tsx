import { ForkGateButton } from "./ForkGateButton";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { useForkGate } from "./useForkGate";

/** On a machine with Vlad's fork gate, the gated button replaces the stock update button. */
export function SidebarUpdateSlot() {
  const gate = useForkGate();
  const { status } = gate;
  return status !== null && status.state !== "off" ? (
    <ForkGateButton gate={{ ...gate, status }} />
  ) : (
    <SidebarUpdatePill />
  );
}
