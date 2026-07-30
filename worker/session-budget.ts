import { DurableObject } from "cloudflare:workers";

export type SessionBudgetDecision = {
  allowed: boolean;
  count: number;
  limit: number;
};

type CountRow = {
  query_count: number;
};

/**
 * A strongly consistent, monotonic query ledger for one opaque session ID.
 *
 * Every session ID maps to one Durable Object instance. The SQLite update and
 * comparison happen in one statement, so concurrent requests cannot overspend
 * the budget.
 */
export class SessionBudget extends DurableObject<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_budget (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        query_count INTEGER NOT NULL CHECK (query_count >= 0)
      ) STRICT;
      INSERT OR IGNORE INTO session_budget (singleton, query_count)
      VALUES (1, 0);
    `);
  }

  async consume(limit: number): Promise<SessionBudgetDecision> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
      throw new RangeError("session budget limit is outside the supported range");
    }
    const updated = this.ctx.storage.sql
      .exec<CountRow>(
        `
          UPDATE session_budget
          SET query_count = query_count + 1
          WHERE singleton = 1 AND query_count < ?
          RETURNING query_count
        `,
        limit,
      )
      .toArray();
    if (updated.length === 1) {
      return { allowed: true, count: updated[0].query_count, limit };
    }
    const current = this.ctx.storage.sql
      .exec<CountRow>(
        "SELECT query_count FROM session_budget WHERE singleton = 1",
      )
      .one();
    return { allowed: false, count: current.query_count, limit };
  }

  async inspect(): Promise<number> {
    return this.ctx.storage.sql
      .exec<CountRow>(
        "SELECT query_count FROM session_budget WHERE singleton = 1",
      )
      .one().query_count;
  }
}
