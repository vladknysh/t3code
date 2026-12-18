import type { QuickList } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "./config.ts";
import * as Keybindings from "./keybindings.ts";
import * as QuickLists from "./quickLists.ts";
import { ServerSettingsService } from "./serverSettings.ts";

const layerQuickLists = () =>
  QuickLists.layer.pipe(
    Layer.provideMerge(Keybindings.layer),
    Layer.provideMerge(ServerSettingsService.layerTest()),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3code-quick-lists-test-" })),
    ),
  );

const REVIEW: QuickList = {
  id: "review",
  title: "Review",
  items: [
    { kind: "prompt", title: "Explain the diff", text: "Explain this diff in three lines." },
    { kind: "separator" },
    { kind: "command", command: "diff.toggle" },
  ],
};

it.layer(NodeServices.layer)("QuickListService", (it) => {
  it.effect("keeps a list's shortcut in keybindings.json through save, rebind and delete", () =>
    Effect.gen(function* () {
      const quickLists = yield* QuickLists.QuickListService;

      const saved = yield* quickLists.save({ list: REVIEW, shortcut: "mod+shift+m" });
      assert.strictEqual(saved.shortcut, "mod+shift+m");

      // Leaving `shortcut` out keeps the binding; a new key replaces the old one.
      yield* quickLists.save({ list: { ...REVIEW, title: "Code review" } });
      const rebound = yield* quickLists.save({ list: REVIEW, shortcut: "ctrl+m" });
      assert.strictEqual(rebound.shortcut, "ctrl+m");
      const [entry] = yield* quickLists.list;
      assert.deepEqual(entry, { list: REVIEW, shortcut: "ctrl+m" });

      yield* quickLists.remove("review");
      assert.deepEqual(yield* quickLists.list, []);
      const { keybindings } = yield* (yield* Keybindings.Keybindings).loadConfigState;
      assert.isFalse(keybindings.some((rule) => rule.command === "quickList.review.open"));
    }).pipe(Effect.provide(layerQuickLists())),
  );

  it.effect("refuses a bad shortcut before saving the list", () =>
    Effect.gen(function* () {
      const quickLists = yield* QuickLists.QuickListService;
      const error = yield* Effect.flip(quickLists.save({ list: REVIEW, shortcut: "mod+" }));
      assert.match(error.message, /is not a shortcut/);
      assert.deepEqual(yield* quickLists.list, []);
    }).pipe(Effect.provide(layerQuickLists())),
  );
});
