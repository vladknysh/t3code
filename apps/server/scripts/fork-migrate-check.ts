#!/usr/bin/env node
// Fork gate: runs this checkout's migrations on a CLONE of a real database, so an upstream merge
// that would break existing data fails here instead of on the daily driver.
// Usage: node apps/server/scripts/fork-migrate-check.ts --db /tmp/clone/statev2.sqlite
// Never point --db at a live database: migrations write to it.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { Command, Flag } from "effect/cli";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

import { BUILD_MIGRATION_HEAD, runMigrations } from "../src/persistence/Migrations.ts";

class IntegrityCheckError extends Schema.TaggedError<IntegrityCheckError>()("IntegrityCheckError", {
  result: Schema.String,
}) {
  override get message(): string {
    return `quick_check failed: ${this.result}`;
  }
}

const check = Command.make("fork-migrate-check", { db: Flag.String("db") }, ({ db }) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe("PRAGMA foreign_keys = ON").unprepared;
    const executed = yield* runMigrations();
    const [integrity] = yield* sql<{ readonly quick_check: string }>`PRAGMA quick_check`;
    if (integrity?.quick_check !== "ok") {
      return yield* new IntegrityCheckError({ result: integrity?.quick_check ?? "no result" });
    }
    yield* Console.log(`ok: migration head ${BUILD_MIGRATION_HEAD}, ran ${executed.length}`);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: db }))),
);

Command.run(check, { version: "0" }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
