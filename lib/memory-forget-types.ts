export interface MemoryItem {
  id: string;
  text: string;
  scope: string;
}

export interface MemoryScopeTarget {
  userId: string;
  scope?: string;
  label: string;
}

export interface MemoryScopeOutcome {
  scope: string;
  status: "done" | "failed" | "pending";
  /** Entries confirmed forgotten/deleted in this scope (or matching spans in dry-run preview). */
  count: number;
  /** Multi-source semantic blocks preserved after stripping this session's span bindings. */
  detachedCount: number;
  purgedSpans?: number;
  purgedSbs?: number;
  trimmedSbs?: number;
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
  /** Scopes queried for this delete / preview. */
  scopes: string[];
  /** Spans/blocks deleted (or matched in dry-run preview) for the target sessions. */
  count: number;
  items: MemoryItem[];
  /** Multi-source semantic blocks kept because other sessions back them too. */
  detached: MemoryItem[];
  scopeResults?: MemoryScopeOutcome[];
}
