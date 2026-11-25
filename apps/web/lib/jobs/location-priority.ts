export function canadianLocationPriority(job: { locations: readonly { city: string; province: string | null }[] }): number {
  if (job.locations.some((l) => l.province === "AB" && l.city.toLowerCase() === "calgary")) return 0;
  if (job.locations.some((l) => l.province === "AB")) return 1;
  return 2;
}
