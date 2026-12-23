export interface MemoryItem {
  id: string;
  text: string;
  scope: string;
}

export interface MemoryScopeOutcome {
  scope: string;
  status: "done" | "failed" | "pending";
  /** Entries confirmed forgotten/deleted in this collection (0 when dry-run preview). */
  count: number;
  /** Entries preserved and stripped of this session's source. */
  detachedCount: number;
  error?: string;
}

export interface MemoryPartialResult {
  configured: boolean;
  scopes: string[];
  count: number;
  items: MemoryItem[];
  detached: MemoryItem[];
  scopeResults: MemoryScopeOutcome[];
}

export interface MemoryForgetResult {
  configured: boolean;
  /** Collections queried for this delete / preview (`scope/collection`). */
  scopes: string[];
  /** Entries deleted: no other session backs them. */
  count: number;
  items: MemoryItem[];
  /** Entries kept because other sessions back them too; only this session's source goes. */
  detached: MemoryItem[];
  scopeResults?: MemoryScopeOutcome[];
}
