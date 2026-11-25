import type { CandidateStatus } from "./candidates";

export const QUEUE_FILTERS = {
  review: { label: "Needs attention", statuses: ["pending_review", "verified", "discovered", "validating", "unsupported"] },
  registered: { label: "Registered", statuses: ["registered"] },
  overlaps: { label: "Possible duplicates", statuses: ["pending_review", "verified", "discovered", "validating", "unsupported"] },
  rejected: { label: "Rejected", statuses: ["rejected"] },
  all: { label: "All", statuses: [] },
  links: { label: "Link only", statuses: [] },
} satisfies Record<string, { label: string; statuses: CandidateStatus[] }>;

export type DiscoveryQueueFilter = keyof typeof QUEUE_FILTERS;

export interface DiscoveryQueueOptions {
  filter: DiscoveryQueueFilter;
  query: string;
  page: number;
  /** Optional provider filter (a SourceProvider value); null = all providers. */
  provider?: string | null;
}

/** Providers offered by the queue's provider filter (values of SourceProvider). */
export const QUEUE_PROVIDERS = ["greenhouse", "lever", "ashby", "smartrecruiters", "workday", "company_site"] as const;
