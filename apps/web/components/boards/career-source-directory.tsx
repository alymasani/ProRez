"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect } from "@/components/ui/input";
import type { DirectorySource } from "@/lib/discovery/source-directory";

const PAGE_SIZE = 12;
const GEOGRAPHIES = [
  ["Calgary employers", "Calgary"],
  ["Other Alberta employers", "Other Alberta"],
  ["Canada-wide employers", "Canada-wide"],
  ["International employers hiring in Canada", "International employers hiring in Canada"],
  ["Government and university sources", "Government and universities"],
  ["General job boards and aggregators", "Job boards and aggregators"],
] as const;

const geographyLabels = new Map<string, string>(GEOGRAPHIES);
const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("en-CA");

export function CareerSourceDirectory({ sources }: { sources: readonly DirectorySource[] }) {
  const [query, setQuery] = useState("");
  const [geography, setGeography] = useState("");
  const [page, setPage] = useState(0);
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean);
  const matches = sources.filter((source) => {
    if (geography && source.geography !== geography) return false;
    const searchText = normalize(`${source.employer} ${source.host} ${source.provider ?? ""} ${source.geography}`);
    return terms.every((term) => searchText.includes(term));
  });
  const first = page * PAGE_SIZE;
  const results = matches.slice(first, first + PAGE_SIZE);

  return (
    <Card id="career-source-directory" aria-labelledby="career-source-directory-title">
      <CardHeader className="border-b border-border/70 pb-4">
        <CardTitle id="career-source-directory-title"><h2>Canadian career source directory</h2></CardTitle>
        <CardDescription>Browse employer career pages and job portals. Scheduled sources import jobs into ProRez.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px]">
          <label className="space-y-1.5 text-xs font-medium text-foreground">
            <span>Find a career source</span>
            <Input
              type="search"
              value={query}
              placeholder="Employer, domain or provider"
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(0);
              }}
            />
          </label>
          <label className="space-y-1.5 text-xs font-medium text-foreground">
            <span>Coverage</span>
            <NativeSelect
              value={geography}
              onChange={(event) => {
                setGeography(event.target.value);
                setPage(0);
              }}
            >
              <option value="">All sources</option>
              {GEOGRAPHIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </label>
        </div>
        <p aria-live="polite" className="text-xs text-muted-foreground tabular-nums">
          {matches.length === 0 ? "No matching career sources." : `Showing ${first + 1}–${first + results.length} of ${matches.length} sources`}
        </p>
        {results.length > 0 ? (
          <ul className="divide-y divide-border/75 overflow-hidden rounded-lg border border-border" aria-label="Career sources">
            {results.map((source) => (
              <li
                key={source.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 transition-colors duration-100 hover:bg-surface-subtle/60"
              >
                <div className="min-w-0">
                  <a
                    className="inline-flex items-center gap-1.5 break-words text-[13.5px] font-semibold text-foreground underline-offset-4 transition-colors hover:text-primary hover:underline"
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {source.employer}
                    <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
                  </a>
                  <p className="break-all font-mono text-[11px] text-muted-foreground">
                    {[geographyLabels.get(source.geography) ?? source.geography, source.provider, source.host].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {source.activeJobs !== null ? (
                    <span className="font-mono text-xs text-muted-foreground tabular-nums">{source.activeJobs} active</span>
                  ) : null}
                  <Badge variant={source.status === "Sync scheduled" ? "success" : "outline"}>{source.status}</Badge>
                  {source.status === "Needs review" ? (
                    <Link
                      href={`/boards?discoveryStatus=all&discoveryQ=${encodeURIComponent(source.url)}#discovery-title`}
                      className="text-xs font-medium text-primary underline-offset-4 hover:underline"
                    >
                      Review source
                    </Link>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {matches.length > PAGE_SIZE ? (
          <nav className="flex items-center justify-end gap-2" aria-label="Career source pages">
            <Button type="button" variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
              <ChevronLeft aria-hidden="true" /> Previous
            </Button>
            <Button type="button" variant="outline" size="sm" disabled={first + results.length >= matches.length} onClick={() => setPage(page + 1)}>
              Next <ChevronRight aria-hidden="true" />
            </Button>
          </nav>
        ) : null}
      </CardContent>
    </Card>
  );
}
