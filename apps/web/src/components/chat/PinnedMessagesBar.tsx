import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react";
import {
  type AssistantCitation,
  type MessageId,
  type ScopedThreadRef,
  ThreadTag,
} from "@t3tools/contracts";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "@t3tools/client-runtime/state/entities";
import { assistantMessageOpening } from "@t3tools/shared/threadFindText";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useContext } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { ListIcon, PinIcon, PinOffIcon, XIcon } from "lucide-react";

import { openAssistantCitation, useSideChatParentId } from "~/lib/assistantCitationNavigation";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { cn } from "~/lib/utils";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

/**
 * Pins are thread tags named `pin:<key>`, in the order they were added. The official T3 Code
 * server already stores, syncs and replays tags, and no official client shows them, so this
 * frontend pins replies without a server change. Tags hold 64 characters and most message ids
 * are longer (imported and provider ids reach 95), so the tag keeps a 53-bit hash of the id.
 */
const PIN_TAG_PREFIX = "pin:";
const decodeTag = Schema.decodeSync(ThreadTag);

/** cyrb53: a fast, well-spread 53-bit string hash, in base 36 (at most 11 characters). */
function pinKey(messageId: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < messageId.length; index++) {
    const code = messageId.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const pinTag = (key: string): ThreadTag => decodeTag(`${PIN_TAG_PREFIX}${key}`);

/** How much of a reply's rendered opening the bar keeps for its preview and its jump. */
const PREVIEW_MAX = 300;

/** How many older history pages a jump reads looking for a pinned reply that is not loaded. */
const MAX_HISTORY_PAGES = 30;

/**
 * A pinned agent reply as the bar shows it. While the reply is not loaded only its `key` is
 * known: `messageId`, `markdown` and `preview` are null until a history page brings it in.
 */
export interface PinnedMessage {
  readonly key: string;
  readonly messageId: MessageId | null;
  /** The reply's opening as rendered, one line. */
  readonly preview: string | null;
  readonly markdown: string | null;
}

const EMPTY_PINS: ReadonlyArray<PinnedMessage> = [];
const EMPTY_PINS_ATOM = Atom.make(EMPTY_PINS);

/**
 * How many pins back from the newest the bar shows, per thread until the app reloads. It lives
 * outside the bar because opening a pin navigates, and that remounts the bar.
 */
const barStepsBackAtomFamily = Atom.family((_key: string) => Atom.make(0).pipe(Atom.keepAlive));

// Rendering markdown to find its opening is not free, so each reply is rendered once.
const openingCache = new Map<string, string>();
function openingOf(markdown: string): string {
  let opening = openingCache.get(markdown);
  if (opening === undefined) {
    opening = assistantMessageOpening(markdown, PREVIEW_MAX);
    if (openingCache.size > 200) openingCache.clear();
    openingCache.set(markdown, opening);
  }
  return opening;
}

const pinnedMessagesAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous: ReadonlyArray<PinnedMessage> = EMPTY_PINS;
  return Atom.make((get) => {
    const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
    const pinKeys = new Set<string>();
    for (const tag of projection?.thread.tags ?? []) {
      if (tag.startsWith(PIN_TAG_PREFIX)) pinKeys.add(tag.slice(PIN_TAG_PREFIX.length));
    }
    if (projection === undefined || pinKeys.size === 0) return (previous = EMPTY_PINS);
    // Older pages merge into the turn items, not the message list. This projection leaves
    // streamed text out, so each pinned reply reads its own text atom, which a finished reply
    // never updates.
    const loaded = new Map<string, { messageId: MessageId; itemId: string }>();
    for (const { item } of projection.visibleTurnItems) {
      if (item.type !== "assistant_message") continue;
      const itemKey = pinKey(item.messageId);
      if (pinKeys.has(itemKey)) loaded.set(itemKey, { messageId: item.messageId, itemId: item.id });
    }
    const next = [...pinKeys].map((pinKeyValue): PinnedMessage => {
      const reply = loaded.get(pinKeyValue);
      const markdown =
        reply === undefined
          ? null
          : get(environmentThreadDetails.assistantMessageTextAtom(ref, reply.itemId));
      const preview = markdown === null ? null : openingOf(markdown);
      const messageId = reply?.messageId ?? null;
      const known = previous.find((pin) => pin.key === pinKeyValue);
      if (
        known !== undefined &&
        known.messageId === messageId &&
        known.markdown === markdown &&
        known.preview === preview
      ) {
        return known;
      }
      return { key: pinKeyValue, messageId, markdown, preview };
    });
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`web-thread-pinned-messages:${key}`));
});

/** The thread's pinned agent replies, oldest first. */
export function usePinnedMessages(ref: ScopedThreadRef | null): ReadonlyArray<PinnedMessage> {
  return useAtomValue(ref === null ? EMPTY_PINS_ATOM : pinnedMessagesAtomFamily(threadKey(ref)));
}

/**
 * Whether the pinned bar shows above the chat, per device. The pin button in the thread
 * header hides and shows it; hidden pins stay reachable through that button and the minimap.
 */
const PINNED_BAR_VISIBLE_KEY = "t3code:pinned-bar-visible";
export function usePinnedBarVisible() {
  return useLocalStorage(PINNED_BAR_VISIBLE_KEY, true, Schema.Boolean);
}

/** Each loaded pinned reply's opening, by message id, for the minimap. */
export function usePinnedPreviews(ref: ScopedThreadRef | null): ReadonlyMap<string, string> {
  const previews = new Map<string, string>();
  for (const pin of usePinnedMessages(ref)) {
    if (pin.messageId !== null && pin.preview !== null) previews.set(pin.messageId, pin.preview);
  }
  return previews;
}

/** Pins or unpins one agent reply by its key; the server keeps the tag for every device. */
function useSetMessagePin() {
  const gt = useGT();
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, gt`Could not update the pin`);
  return (ref: ScopedThreadRef, key: string, pinned: boolean) =>
    setTag({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, tag: pinTag(key), tagged: pinned },
    });
}

/** The reply's rendered element when it is on screen, as quote links find it. */
function replySource(ref: ScopedThreadRef, messageId: MessageId): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]")].find(
      (element) =>
        element.dataset.assistantCitationSource === messageId &&
        element.dataset.assistantCitationThread === ref.threadId &&
        element.dataset.assistantCitationEnvironment === ref.environmentId,
    ) ?? null
  );
}

/**
 * Opens a pinned reply the way a quote link does: it loads older history, opens the fold the
 * reply sits in, scrolls to it and flashes its opening. The quote is that opening, read from the
 * page when the reply is on screen, else rendered from its markdown. Null while it is not loaded.
 */
function pinCitation(ref: ScopedThreadRef, pin: PinnedMessage): AssistantCitation | null {
  if (pin.messageId === null || pin.preview === null) return null;
  const opening = captureAssistantMessageOpening(replySource(ref, pin.messageId), pin.preview);
  if (opening === null) return null;
  return { version: 1, ...ref, messageId: pin.messageId, ...opening };
}

/** The pin toggle in an agent reply's action row. */
export function MessagePinButton({
  threadRef,
  messageId,
}: {
  threadRef: ScopedThreadRef;
  messageId: MessageId;
}) {
  const gt = useGT();
  const key = pinKey(messageId);
  const pinned = usePinnedMessages(threadRef).some((pin) => pin.key === key);
  const setPin = useSetMessagePin();
  const label = pinned ? gt`Unpin message` : gt`Pin message`;
  const Icon = pinned ? PinOffIcon : PinIcon;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          aria-label={label}
          aria-pressed={pinned}
          onClick={() => void setPin(threadRef, key, !pinned)}
        />
      }
      label={<p>{label}</p>}
    >
      <Icon className="size-3" />
    </SharedTooltipTrigger>
  );
}

/**
 * Telegram's pinned bar in T3's look: it shows one pinned reply at a time, newest first. A click
 * opens that reply and moves the bar to the next older pin, so repeated clicks walk every pin.
 * The segments on the left show which pin is on screen. One pin unpins with ×; more open a list.
 */
export function PinnedMessagesBar({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const navigate = useNavigate();
  const pins = usePinnedMessages(threadRef);
  const setPin = useSetMessagePin();
  const parentThreadId = useSideChatParentId(threadRef);
  // Counts back from the newest pin, so a new pin shows at once and unpins keep the place.
  const [stepsBack, setStepsBack] = useAtom(barStepsBackAtomFamily(threadKey(threadRef)));
  const registry = useContext(RegistryContext);
  const loadHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load pinned reply history",
  });

  const [barVisible] = usePinnedBarVisible();

  const openNow = (target: PinnedMessage) => {
    const citation = pinCitation(threadRef, target);
    if (citation !== null) openAssistantCitation(navigate, citation, parentThreadId);
  };

  if (pins.length === 0 || !barVisible) return null;
  const index = pins.length - 1 - (stepsBack % pins.length);
  const pin = pins[index]!;
  const position = index + 1;
  const total = pins.length;

  const open = async (target: PinnedMessage) => {
    // A paged-out reply is known only by its hash, so read older pages until one holds it.
    const current = () =>
      registry
        .get(pinnedMessagesAtomFamily(threadKey(threadRef)))
        .find((item) => item.key === target.key);
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const pinned = current();
      if (pinned === undefined) return;
      if (pinned.preview !== null) return openNow(pinned);
      const result = await loadHistory({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      });
      if (result._tag !== "Success" || result.value._tag === "noop") break;
    }
    toastManager.add({
      type: "warning",
      title: gt`Could not find the pinned reply`,
      description: gt`It may be older than the history this thread loads, or removed.`,
    });
  };

  return (
    // The bar lines up with the message column, clear of the thread details card beside it.
    <div className="pointer-events-auto mx-auto w-[calc(100%-2rem)] max-w-(--chat-content-max-width) pt-2">
      <div className="surface-glass flex items-stretch gap-1 rounded-xl border p-1 text-sm shadow-xs">
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-stretch gap-2.5 rounded-lg px-2 py-1 text-start hover:bg-accent/60 focus-visible:outline-2 focus-visible:outline-ring"
          aria-label={gt`Go to pinned message ${{ position }} of ${{ total }}`}
          onClick={() => {
            void open(pin);
            setStepsBack(stepsBack + 1);
          }}
        >
          <PinSegments count={pins.length} active={index} />
          <span className="flex min-w-0 flex-col">
            <span className="text-xs font-medium text-primary">
              {pins.length === 1 ? (
                <T>Pinned message</T>
              ) : (
                gt`Pinned message ${{ position }} of ${{ total }}`
              )}
            </span>
            <span className="truncate text-foreground/90">
              {pin.preview ?? gt`Older reply. Click to load it.`}
            </span>
          </span>
        </button>
        {pins.length === 1 ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                className="self-center"
                aria-label={gt`Unpin message`}
                onClick={() => void setPin(threadRef, pin.key, false)}
              />
            }
            label={<p>{gt`Unpin message`}</p>}
          >
            <XIcon />
          </SharedTooltipTrigger>
        ) : (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  className="self-center"
                  aria-label={gt`All pinned messages`}
                />
              }
            >
              <ListIcon />
            </MenuTrigger>
            <MenuPopup align="end" className="w-80 max-w-[calc(100vw-2rem)]">
              {pins.toReversed().map((item) => (
                <MenuItem
                  key={item.key}
                  className="group/pin"
                  onClick={() => {
                    void open(item);
                    setStepsBack(pins.length - 1 - pins.indexOf(item));
                  }}
                >
                  <PinIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="ms-2 min-w-0 flex-1 truncate">
                    {item.preview ?? gt`Older reply. Click to load it.`}
                  </span>
                  <SharedTooltipTrigger
                    render={
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt`Unpin message`}
                        onClick={(event) => {
                          // Unpinning keeps the list open; the row's own click opens the reply.
                          event.stopPropagation();
                          void setPin(threadRef, item.key, false);
                        }}
                      />
                    }
                    label={<p>{gt`Unpin message`}</p>}
                  >
                    <PinOffIcon />
                  </SharedTooltipTrigger>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        )}
      </div>
    </div>
  );
}

/** Telegram's left rail: one segment per pin, at most four at a time, the shown pin lit. */
function PinSegments({ count, active }: { count: number; active: number }) {
  const visible = Math.min(count, 4);
  const first = Math.min(Math.max(0, active - visible + 1), count - visible);
  return (
    <span aria-hidden="true" className="flex w-0.5 shrink-0 flex-col gap-0.5 py-0.5">
      {Array.from({ length: visible }, (_, offset) => (
        <span
          key={offset}
          className={cn(
            "min-h-1 flex-1 rounded-full",
            first + offset === active ? "bg-primary" : "bg-primary/25",
          )}
        />
      ))}
    </span>
  );
}

/**
 * The pin button in the thread header: the pin count, and a click hides or shows the pinned bar.
 * It shows only while the thread has pins.
 */
export function PinnedMessagesToggle({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const count = usePinnedMessages(threadRef).length;
  const [visible, setVisible] = usePinnedBarVisible();
  if (count === 0) return null;
  const label = visible ? gt`Hide pinned messages` : gt`Show pinned messages`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          className="shrink-0"
          aria-label={label}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        />
      }
      label={<p>{label}</p>}
    >
      <PinIcon className={cn("size-3.5", visible && "text-primary")} />
      <span className="tabular-nums">{count}</span>
    </SharedTooltipTrigger>
  );
}
