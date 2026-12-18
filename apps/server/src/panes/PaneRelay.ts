import type { PaneIntent, PaneIntentDelivery, PaneLayoutSnapshot } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

/**
 * Relays pane intents from agents to app windows. Pane layout lives in each window, so the server
 * only remembers the layout the most recent window reported and hands intents to that window:
 * the one the user acted in last. Nothing is stored; a restart starts empty.
 */
export class PaneRelay extends Context.Service<
  PaneRelay,
  {
    /** The window's intents, while it stays subscribed. */
    readonly subscribe: (clientId: string) => Stream.Stream<PaneIntentDelivery>;
    readonly report: (clientId: string, layout: PaneLayoutSnapshot) => Effect.Effect<void>;
    /** The last reported layout, or null when no window is connected. */
    readonly read: Effect.Effect<PaneLayoutSnapshot | null>;
    /** Every connected window's last layout, the one used last first. */
    readonly readAll: Effect.Effect<ReadonlyArray<PaneLayoutSnapshot>>;
    /** Hands the intent to the active window; false when no window is connected. */
    readonly send: (intent: PaneIntent) => Effect.Effect<boolean>;
  }
>()("t3/panes/PaneRelay") {}

export const layer = Layer.sync(PaneRelay, () => {
  const windows = new Map<string, Queue.Queue<PaneIntentDelivery>>();
  const layouts = new Map<string, PaneLayoutSnapshot>();
  // Most recent last.
  const order: Array<string> = [];
  let nextId = 0;
  const touch = (clientId: string) => {
    const index = order.indexOf(clientId);
    if (index !== -1) order.splice(index, 1);
    order.push(clientId);
  };
  const active = () => order.findLast((clientId) => windows.has(clientId)) ?? null;
  return PaneRelay.of({
    subscribe: (clientId) =>
      Stream.unwrap(
        Effect.acquireRelease(
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<PaneIntentDelivery>();
            windows.set(clientId, queue);
            touch(clientId);
            return queue;
          }),
          (queue) =>
            Effect.sync(() => {
              if (windows.get(clientId) !== queue) return;
              windows.delete(clientId);
              layouts.delete(clientId);
            }),
        ).pipe(Effect.map((queue) => Stream.fromQueue(queue))),
      ),
    report: Effect.fn("PaneRelay.report")((clientId: string, layout: PaneLayoutSnapshot) =>
      Effect.sync(() => {
        layouts.set(clientId, layout);
        touch(clientId);
      }),
    ),
    read: Effect.sync(() => {
      const clientId = active();
      return clientId === null ? null : (layouts.get(clientId) ?? null);
    }),
    readAll: Effect.sync(() =>
      order.toReversed().flatMap((clientId) => {
        const layout = windows.has(clientId) ? layouts.get(clientId) : undefined;
        return layout === undefined ? [] : [layout];
      }),
    ),
    send: Effect.fn("PaneRelay.send")(function* (intent) {
      const clientId = active();
      const queue = clientId === null ? undefined : windows.get(clientId);
      if (queue === undefined) return false;
      nextId += 1;
      yield* Queue.offer(queue, { id: String(nextId), intent });
      return true;
    }),
  });
});
