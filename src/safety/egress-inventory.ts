/**
 * Egress inventory (R20).
 *
 * Records which content *categories* left the host to which provider category,
 * so a learner can be shown a consent summary before ingestion. This is
 * metadata only — it never stores raw content (which could itself contain a
 * secret); it counts categories and calls.
 */

/** Content categories the gate distinguishes when sending to a provider. */
export type EgressCategory = "trusted" | "untrusted" | "web-research";

export interface EgressEvent {
  category: EgressCategory;
  /** How many message segments of this category were in the call. */
  count: number;
}

export interface EgressSummary {
  /** The wrapped provider's family (e.g. "anthropic"). */
  providerFamily: string;
  /** Total gated provider calls observed. */
  totalCalls: number;
  /** Distinct content categories that were sent. */
  categories: EgressCategory[];
  /** Per-category segment counts across all calls. */
  byCategory: Record<EgressCategory, number>;
}

/**
 * Accumulates egress events. One inventory per wrapped provider instance; the
 * gate records an event set per call.
 */
export class EgressInventory {
  private readonly providerFamily: string;
  private totalCalls = 0;
  private readonly byCategory: Record<EgressCategory, number> = {
    trusted: 0,
    untrusted: 0,
    "web-research": 0,
  };

  constructor(providerFamily: string) {
    this.providerFamily = providerFamily;
  }

  /** Record one gated provider call described by its per-category segment counts. */
  record(events: EgressEvent[]): void {
    this.totalCalls += 1;
    for (const e of events) {
      this.byCategory[e.category] += e.count;
    }
  }

  summary(): EgressSummary {
    const categories = (Object.keys(this.byCategory) as EgressCategory[]).filter(
      (c) => this.byCategory[c] > 0,
    );
    return {
      providerFamily: this.providerFamily,
      totalCalls: this.totalCalls,
      categories,
      byCategory: { ...this.byCategory },
    };
  }
}
