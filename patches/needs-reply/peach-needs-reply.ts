// Local inbox metadata only: never opens a chat, marks it read, or sends.
export type ReplyRow = { id: string; activity: number; participants: readonly number[] };
export type ReplyMessage = { conversationId: string; senderId: number; timestamp: number; type: string; unsent?: boolean };
export type Direction = "incoming" | "outgoing" | "unknown";
export type ReplyResult = { activity: number; direction: Direction; lastReadTimestamp?: number | null };
export type ReplyScanState = { results: ReadonlyMap<string, ReplyResult>; pending: number; unknown: number; blocked: boolean };
export const emptyReplyScan = (): ReplyScanState => ({ results: new Map(), pending: 0, unknown: 0, blocked: false });

export function latestDirection(row: ReplyRow, ourProfileId: number, messages: readonly ReplyMessage[]): Direction {
  let newest: ReplyMessage | undefined;
  let ambiguous = false;
  for (const message of messages) {
    if (message.conversationId !== row.id || !Number.isFinite(message.timestamp) || message.unsent ||
        message.type === "Unsent" || message.type === "Retract" || message.type === "Unknown") continue;
    if (!newest || message.timestamp > newest.timestamp) { newest = message; ambiguous = false; }
    else if (message.timestamp === newest.timestamp && message.senderId !== newest.senderId) ambiguous = true;
  }
  // The inbox says there was newer activity: a cached older message isn't proof.
  if (!newest || ambiguous || newest.timestamp < row.activity) return "unknown";
  if (newest.senderId === ourProfileId) return "outgoing";
  return row.participants.includes(newest.senderId) ? "incoming" : "unknown";
}

type Sources = {
  cached: (id: string) => readonly ReplyMessage[] | undefined;
  read: (id: string) => Promise<readonly ReplyMessage[] | { messages: readonly ReplyMessage[]; lastReadTimestamp: number | null }>;
  changed: (state: ReplyScanState) => void;
};
function sameRow(a: ReplyRow | undefined, b: ReplyRow): boolean {
  return a !== undefined && a.activity === b.activity &&
    a.participants.length === b.participants.length &&
    a.participants.every((id, i) => id === b.participants[i]);
}
export class NeedsReplyIndex {
  #sources: Sources;
  #account: number | undefined;
  #enabled = false;
  #generation = 0;
  #wanted = new Map<string, ReplyRow>();
  #results = new Map<string, ReplyResult>();
  #running = false;
  #blocked = false;

  constructor(sources: Sources) { this.#sources = sources; }

  update(enabled: boolean, ourProfileId: number, rows: readonly ReplyRow[]): void {
    const accountChanged = ourProfileId !== this.#account;
    if (accountChanged || enabled !== this.#enabled) { ++this.#generation; this.#blocked = false; }
    if (accountChanged) this.#results.clear();
    if (enabled && !this.#enabled) {
      // Retry unknowns on a deliberate reopen, not in a background loop.
      for (const [id, result] of this.#results) if (result.direction === "unknown") this.#results.delete(id);
    }
    this.#account = ourProfileId;
    this.#enabled = enabled;
    const previous = this.#wanted;
    this.#wanted = new Map(rows.map(row => [row.id, row]));
    for (const [id, row] of this.#wanted) {
      const prior = previous.get(id);
      if (prior && !sameRow(prior, row)) this.#results.delete(id);
    }
    for (const id of this.#results.keys()) if (!this.#wanted.has(id)) this.#results.delete(id);
    this.#report();
    if (enabled && !this.#running && !this.#blocked) void this.#work();
  }

  dispose(): void { this.#enabled = false; ++this.#generation; this.#wanted.clear(); this.#results.clear(); }

  #next(): ReplyRow | undefined {
    return [...this.#wanted.values()].find(row => this.#results.get(row.id)?.activity !== row.activity);
  }
  #report(): void {
    let pending = 0, unknown = 0;
    for (const row of this.#wanted.values()) {
      const result = this.#results.get(row.id);
      if (!result || result.activity !== row.activity) { if (this.#blocked) unknown++; else pending++; }
      else if (result.direction === "unknown") unknown++;
    }
    this.#sources.changed({ results: new Map(this.#results), pending: this.#enabled ? pending : 0, unknown: this.#enabled ? unknown : 0, blocked: this.#enabled && this.#blocked });
  }
  async #work(): Promise<void> {
    this.#running = true;
    let consecutiveFailures = 0;
    let workGeneration = this.#generation;
    try {
      while (this.#enabled && !this.#blocked && this.#account !== undefined) {
        if (workGeneration !== this.#generation) { consecutiveFailures = 0; workGeneration = this.#generation; }
        const row = this.#next();
        if (!row) break;
        const generation = this.#generation;
        const account = this.#account;
        let direction: Direction = "unknown";
        let lastReadTimestamp: number | null | undefined;
        try {
          direction = latestDirection(row, account, this.#sources.cached(row.id) ?? []);
          if (direction === "unknown") {
            const result = await this.#sources.read(row.id);
            if ("messages" in result) {
              direction = latestDirection(row, account, result.messages);
              lastReadTimestamp = result.lastReadTimestamp;
            } else {
              direction = latestDirection(row, account, result);
            }
          }
          consecutiveFailures = 0;
        } catch {
          consecutiveFailures++;
        }
        if (!this.#enabled || generation !== this.#generation || !sameRow(this.#wanted.get(row.id), row)) continue;
        this.#results.set(row.id, { activity: row.activity, direction, ...(lastReadTimestamp !== undefined ? { lastReadTimestamp } : {}) });
        // Fail closed after repeated network failures instead of hammering the service.
        if (consecutiveFailures >= 3) {
          this.#blocked = true;
          for (const pending of this.#wanted.values()) {
            if (this.#results.get(pending.id)?.activity !== pending.activity) this.#results.set(pending.id, { activity: pending.activity, direction: "unknown" });
          }
          break;
        }
        this.#report();
      }
    } finally {
      this.#running = false;
      if (this.#enabled) this.#report();
    }
  }
}
