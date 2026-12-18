import { assert, describe, it } from "@effect/vitest";

import { gateState, newestNightly } from "./ForkGate.ts";

describe("newestNightly", () => {
  it("picks the newest by date then build number, as its peeled commit", () => {
    const out = [
      "aaa\trefs/tags/v0.1.17-nightly.20261218.6418",
      "bbb\trefs/tags/v0.1.17-nightly.20261218.6431",
      "ccc\trefs/tags/v0.1.17-nightly.20261218.6431^{}",
      "ddd\trefs/tags/v0.1.16-nightly.20261217.9999",
    ].join("\n");
    assert.deepStrictEqual(newestNightly(out), {
      tag: "v0.1.17-nightly.20261218.6431",
      sha: "ccc",
    });
  });
});

describe("gateState", () => {
  const passed = {
    sha: "new",
    version: "0.1.18-nightly.20261218.1",
    upstream: { tag: "v0.1.17-nightly.20261218.6431", sha: "x" },
    checks: [],
    ok: true,
    at: "2026-12-18T00:00:00Z",
  };
  const base = {
    activeRun: null,
    approved: "old",
    installed: "old",
    main: "old",
    latestVerify: passed,
    upstreamTag: "v0.1.17-nightly.20261218.6431",
  };

  it("offers an install only once something newer than this machine is approved", () => {
    assert.strictEqual(gateState({ ...base, approved: "new" }), "update-ready");
    assert.strictEqual(gateState(base), "awaiting-approval");
  });

  it("blocks on a failed check of a build nobody approved", () => {
    assert.strictEqual(gateState({ ...base, latestVerify: { ...passed, ok: false } }), "blocked");
  });

  it("asks for a check when a newer nightly is out", () => {
    const current = { ...base, main: "new", approved: "new", installed: "new" };
    assert.strictEqual(gateState(current), "up-to-date");
    assert.strictEqual(
      gateState({ ...current, upstreamTag: "v0.1.17-nightly.20261219.6440" }),
      "awaiting-approval",
    );
  });
});
