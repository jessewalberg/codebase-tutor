/**
 * The persistence port. Domain modules depend on this interface, never on a
 * concrete SQLite driver (Dependency Inversion). One {@link Store} instance maps
 * to one DB file per onboarded target; the `:memory:` implementation doubles as
 * the test fixture for downstream units.
 *
 * The driver (`node:sqlite`) is fully hidden behind this port so it can be
 * swapped (e.g. for a future native driver) without touching callers.
 */

/** A glossary term, topic, or other unit of corpus content. */
export type CorpusKind = "topic" | "glossary" | "qa" | "why";

export interface CorpusItem {
  id: string;
  title: string;
  kind: CorpusKind;
}

/** A single learner profile; one row per onboarded target. */
export interface LearnerProfile {
  /** Stable id of the onboarded target this profile belongs to. */
  targetId: string;
  displayName: string;
  /** Epoch milliseconds. */
  createdAt: number;
}

export interface WeakSpotEntry {
  id: number;
  topicId: string;
  reason: string;
  /** Epoch milliseconds. */
  createdAt: number;
  resolved: boolean;
}

/** Fields a caller supplies when logging a new weak spot (id + flag are owned by the Store). */
export interface NewWeakSpot {
  topicId: string;
  reason: string;
  createdAt: number;
}

export type ReadinessStatus = "mastered" | "shaky" | "unseen";

export interface Readiness {
  topicId: string;
  /** 0..1 readiness score. */
  score: number;
  status: ReadinessStatus;
  /** Epoch milliseconds of the last update. */
  updatedAt: number;
}

/**
 * An SRS schedule card. The scheduling math (FSRS ease/stability/etc.) is owned
 * by the retention unit (U11); the Store treats {@link SrsCard.state} as opaque
 * JSON and only indexes on `dueAt` for the "due for review" query.
 */
export interface SrsCard {
  /** Topic or vocab-term id this card schedules. */
  cardId: string;
  /** Epoch milliseconds the card is next due. */
  dueAt: number;
  /** Ease/priority tiebreaker for due-ordering (lower = harder = sooner). */
  ease: number;
  /** Opaque FSRS state owned by the retention unit; stored as JSON. */
  state: unknown;
}

export interface CorpusRepository {
  upsert(item: CorpusItem): void;
  get(id: string): CorpusItem | undefined;
  list(): CorpusItem[];
  /** Remove a row by id. No-op when the id is absent. */
  delete(id: string): void;
}

export interface ProfileRepository {
  upsert(profile: LearnerProfile): void;
  get(targetId: string): LearnerProfile | undefined;
}

export interface WeakSpotRepository {
  add(entry: NewWeakSpot): WeakSpotEntry;
  list(opts?: { topicId?: string; includeResolved?: boolean }): WeakSpotEntry[];
  resolve(id: number): void;
}

export interface ReadinessRepository {
  upsert(readiness: Readiness): void;
  get(topicId: string): Readiness | undefined;
  list(): Readiness[];
}

export interface SrsRepository {
  upsert(card: SrsCard): void;
  get(cardId: string): SrsCard | undefined;
  /**
   * Cards due at or before `now`, ordered by `dueAt` then `ease` (most overdue,
   * hardest first). The retention unit owns the meaning of `ease`; the Store
   * only sorts on it.
   */
  due(now: number): SrsCard[];
}

export interface Store {
  readonly corpus: CorpusRepository;
  readonly profile: ProfileRepository;
  readonly weakSpots: WeakSpotRepository;
  readonly readiness: ReadinessRepository;
  readonly srs: SrsRepository;
  /**
   * Run `fn` inside a single transaction: its writes commit atomically on a
   * normal return, and roll back entirely if `fn` throws (the error propagates).
   * Used to keep multi-step persistence (e.g. persist corpus + seed deck) from
   * leaving a half-written DB. Nested calls are not supported.
   */
  transaction<T>(fn: () => T): T;
  close(): void;
}
