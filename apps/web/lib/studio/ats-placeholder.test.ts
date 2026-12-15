import { describe, expect, it } from "vitest";
import { ATS_SCHEMA_VERSION, findPlaceholderMatch, letterContentChecks, resumeContentChecks } from "./ats";
import { displayEmployerName } from "../jobs/employer-display";
import { progressText } from "../quick-apply/messages";
import type { LetterContent, ResumeContent } from "./content";
import type { PackageView } from "../quick-apply/service";

function makeResume(bulletText: string): ResumeContent {
  return {
    kind: "resume",
    header: {
      name: "Sam Rivera",
      headline: "",
      email: "sam@example.test",
      phone: "+1 403 555 0100",
      location: "Calgary, AB",
      links: [{ label: "GitHub", url: "github.com/sam-example" }],
    },
    summary: { text: "", sourceIds: [], origin: "master" },
    skills: [{ group: "Languages", items: ["Java", "TypeScript", "Python"] }],
    entries: [
      {
        experienceId: "e-edu",
        section: "education",
        title: "BSc Software Engineering | Dean's List",
        organization: "Example University",
        location: "Calgary, AB",
        dates: "Sep. 2022 – Jan. 2028 (expected)",
        technologies: "",
        bullets: [],
      },
      {
        experienceId: "e-proj",
        section: "projects",
        title: "Cinema Ticketing App (ENSF 480)",
        organization: "",
        location: "",
        dates: "Nov. 2024 – Dec. 2024",
        technologies: "Java, Spring Boot, JPA, MySQL, React, Stripe",
        bullets: [{ id: "b1", text: bulletText, sourceIds: ["a1"], origin: "ai" }],
      },
    ],
    awards: [],
    sectionOrder: ["education", "projects", "skills"],
    pageLimit: 1,
  };
}

describe("Capital One Quick Apply placeholder validator regression", () => {
  it("bumps ATS_SCHEMA_VERSION so stale validation failures are not reused", () => {
    expect(ATS_SCHEMA_VERSION).toBeGreaterThanOrEqual(2);
  });

  it("accepts the exact Capital One Stripe checkout bullet and other valid engineering phrasing", () => {
    const validBullets = [
      // Exact failed Capital One bullet:
      "Built Stripe checkout for a 4-person course project using a Spring Boot endpoint to create PaymentIntents and a React CardElement form to confirm payment before booking seats",
      // Hyphenated numerical expressions & verified team sizes:
      "Split Power Automate workflows into single-responsibility child flows, cutting memory use from 2–3 GB to under 600 MB and bug-fix turnaround to 4–5 minutes",
      "Collaborated on a 5-person capstone team to verify signatures with per-device HMAC-SHA256 authentication",
      // Parenthesized technical info & verified numerical achievements:
      "Built the interactive React seat map and Spring Boot seat API (per-showtime retrieval, book and release endpoints on JPA/MySQL)",
      "Validated document versioning with 1,294+ automated unit tests and Chromium PDF/DOCX extraction tests",
      // Infinitive "to confirm / to verify" with normal engineering direct objects:
      "Added email token flow to confirm user identity before provisioning workspace access",
      "Implemented checksum validation to verify file integrity across chunked uploads",
    ];

    for (const bullet of validBullets) {
      expect(findPlaceholderMatch(bullet), bullet).toBeNull();
      const checks = resumeContentChecks(makeResume(bullet));
      const fmt = checks.find((c) => c.id === "formatting");
      const ph = checks.find((c) => c.id === "placeholders");
      expect(fmt?.status, bullet).toBe("pass");
      expect(ph?.status, bullet).toBe("pass");
    }
  });

  it("strictly rejects genuine placeholder tokens and unconfirmed draft markers, separating formatting from placeholders", () => {
    const invalidBullets = [
      "Reduced latency by [TBD] percent",
      "Improved throughput by {metric} across backend services",
      "Built checkout flow (to confirm) using Spring Boot",
      "Handled payment retries — to verify.",
      "Migrated database schema (TODO) with zero downtime",
      "Served XXX active users daily",
      "Need to confirm exact benchmark latency",
      "Completed ?? automated tests",
      "Lorem ipsum dolor sit amet",
    ];

    for (const bullet of invalidBullets) {
      expect(findPlaceholderMatch(bullet), bullet).not.toBeNull();
      const checks = resumeContentChecks(makeResume(bullet));
      const fmt = checks.find((c) => c.id === "formatting");
      const ph = checks.find((c) => c.id === "placeholders");
      // Formatting check stays separate from placeholder detection:
      expect(fmt?.status, bullet).toBe("pass");
      expect(ph?.status, bullet).toBe("fail");
      expect(ph?.detail, bullet).toContain("Matched");
    }
  });

  it("normalizes verified employer display names without mutating unrelated companies", () => {
    expect(displayEmployerName("Capitalonecareers")).toBe("Capital One");
    expect(displayEmployerName("Rivianvw")).toBe("Rivian & Volkswagen Group");
    expect(displayEmployerName("Gdmsi")).toBe("General Dynamics Mission Systems");
    expect(displayEmployerName("Affirm")).toBe("Affirm");

    const letter: LetterContent = {
      kind: "cover_letter",
      header: { name: "Sam Rivera", headline: "", email: "sam@example.test", phone: "555-0100", location: "Calgary, AB", links: [] },
      date: "December 15, 2026",
      recipient: { company: "Capitalonecareers", lines: [] },
      greeting: "Dear Hiring Team,",
      paragraphs: [{ id: "p1", text: "At Capital One, backend reliability matters for every payment flow.", sourceIds: [], origin: "ai" }],
      closing: "Sincerely,",
      signature: "Sam Rivera",
      tone: "formal",
      length: "standard",
    };
    const checks = letterContentChecks(letter);
    expect(checks.find((c) => c.id === "employer")?.status).toBe("pass");
  });

  it("formats Telegram failure message once without truncating the bullet, shows Capital One, and notes cached response reuse", () => {
    const err =
      "Generated résumé failed structural checks: No placeholders or unconfirmed markers (Matched \"[TBD]\" in: \"Reduced latency by [TBD]\".) The provider response was saved: retrying makes no new generation call while the inputs are unchanged.";
    const view = {
      package: { id: "pkg-1", status: "failed", revision: 1, letterMode: "with_letter", error: err, handoff: null },
      job: { id: "job-1", title: "Intern, Full Stack Software Engineer", company: "Capitalonecareers", locations: "Toronto, ON" },
      stages: [
        { id: "resume", label: "Résumé", status: "failed", detail: err },
        { id: "review", label: "ATS + HM review", status: "pending", detail: null },
        { id: "letter", label: "Cover letter", status: "pending", detail: null },
      ],
    } as unknown as PackageView;

    const msg = progressText(view);
    expect(msg).toContain("Capital One");
    expect(msg).not.toContain("Capitalonecareers");
    expect(msg).toContain("• Résumé: failed — validation check failed");
    expect(msg).toContain("Saved output available: “Retry failed step” reruns validation without a new generation call");
    // Error string appears once, not repeated in both stage summary and footer:
    expect(msg.split("Matched \"[TBD]\"").length - 1).toBe(1);
  });
});
