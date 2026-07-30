import { DurableObject } from "cloudflare:workers";

export type CompilerBudgetDecision = {
  allowed: boolean;
  count: number;
  limit: number;
};

type CountRow = {
  model_call_count: number;
};

/**
 * A strongly consistent, conservative daily ceiling for paid model calls.
 *
 * The caller addresses one object per UTC date. A reservation is not refunded
 * after provider refusal or failure because the provider may already have
 * billed input tokens. This bounds calls rather than estimating dollars.
 */
export class CompilerBudget extends DurableObject<Env> {
  constructor(state: DurableObjectState, env: Env) {
    super(state, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS compiler_budget (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        model_call_count INTEGER NOT NULL CHECK (model_call_count >= 0)
      ) STRICT;
      INSERT OR IGNORE INTO compiler_budget (singleton, model_call_count)
      VALUES (1, 0);
    `);
  }

  async reserve(limit: number): Promise<CompilerBudgetDecision> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10_000) {
      throw new RangeError("compiler budget limit is outside the supported range");
    }
    const updated = this.ctx.storage.sql
      .exec<CountRow>(
        `
          UPDATE compiler_budget
          SET model_call_count = model_call_count + 1
          WHERE singleton = 1 AND model_call_count < ?
          RETURNING model_call_count
        `,
        limit,
      )
      .toArray();
    if (updated.length === 1) {
      return { allowed: true, count: updated[0].model_call_count, limit };
    }
    const current = this.ctx.storage.sql
      .exec<CountRow>(
        "SELECT model_call_count FROM compiler_budget WHERE singleton = 1",
      )
      .one();
    return { allowed: false, count: current.model_call_count, limit };
  }

  async inspect(): Promise<number> {
    return this.ctx.storage.sql
      .exec<CountRow>(
        "SELECT model_call_count FROM compiler_budget WHERE singleton = 1",
      )
      .one().model_call_count;
  }
}
