/**
 * Frozen synthetic benchmark fixtures for Milestone 5D (40 main postings across
 * 8 engineering categories + 4 holdout postings + realistic master Evidence).
 * All fixtures are synthetic; no personal data or external scrapes.
 */
import type { Evidence } from "./master";
import type { JobContext } from "./proposals";

export type BenchmarkCategory =
  | "embedded"
  | "general_swe"
  | "ml"
  | "backend"
  | "fullstack"
  | "data"
  | "systems"
  | "automation";

export interface BenchmarkPosting {
  id: string;
  category: BenchmarkCategory;
  seniority: "intern" | "coop" | "new_grad";
  holdout?: boolean;
  job: JobContext;
}

export function benchmarkEvidence(): Evidence {
  return {
    userId: "u-benchmark-01",
    header: {
      name: "Jordan Patel",
      headline: "Software Engineering Student",
      email: "jordan.patel@example.com",
      phone: "+1 403 555 0142",
      location: "Calgary, AB",
      links: [{ label: "GitHub", url: "https://github.com/jordanpatel" }],
    },
    summary: "Software engineering undergraduate building embedded firmware, backend APIs, and data pipelines.",
    awards: [
      { text: "Dean's List, Example University", verification: "verified" },
      { text: "1st Place Category Award, National Rocketry Competition", verification: "needs_verification", note: "Confirm category vs overall." },
    ],
    letterPreferences: {},
    masterVersion: 3,
    hash: "bench-master-v1",
    experiences: [
      {
        id: "11111111-1111-1111-1111-111111111101",
        kind: "employment",
        title: "Embedded Software Intern",
        organization: "Apex Avionics Ltd.",
        role: "Embedded Software Intern",
        location: "Calgary, AB",
        startDate: new Date("2025-05-01T00:00:00Z"),
        endDate: new Date("2025-08-31T00:00:00Z"),
        isCurrent: false,
        description: "Summer internship developing STM32 telemetry firmware.",
        technologies: ["C", "C++", "STM32", "FreeRTOS", "SPI", "CAN", "Git"],
        source: "manual",
        accomplishments: [
          { id: "a-emb-1", text: "Implemented DMA-driven SPI sensor drivers in C on STM32 microcontrollers under FreeRTOS, cutting polling overhead by 40%", verification: "verified", note: "", archived: false, position: 0 },
          { id: "a-emb-2", text: "Built a CAN bus telemetry decoder and packet logger in C++ with automated pytest hardware-in-the-loop regression checks", verification: "verified", note: "", archived: false, position: 1 },
          { id: "a-emb-3", text: "Simulated Unscented Kalman Filter altitude estimation in Python against recorded flight logs", verification: "verified", note: "Simulation only, not live flight-tested", archived: false, position: 2 },
        ],
      },
      {
        id: "11111111-1111-1111-1111-111111111102",
        kind: "employment",
        title: "Backend Developer Co-op",
        organization: "Prairie Grid Analytics",
        role: "Backend Developer Co-op",
        location: "Edmonton, AB",
        startDate: new Date("2024-05-01T00:00:00Z"),
        endDate: new Date("2024-12-20T00:00:00Z"),
        isCurrent: false,
        description: "8-month co-op building backend data pipelines and REST services.",
        technologies: ["Python", "PostgreSQL", "FastAPI", "Docker", "SQL", "Linux"],
        source: "manual",
        accomplishments: [
          { id: "a-back-1", text: "Optimized Python ETL batch workflows and PostgreSQL indexes, reducing report runtime from 2 minutes to 15 seconds", verification: "verified", note: "", archived: false, position: 0 },
          { id: "a-back-2", text: "Built FastAPI REST endpoints backed by PostgreSQL and Docker Compose with 35 integration tests in pytest", verification: "verified", note: "", archived: false, position: 1 },
          { id: "a-back-3", text: "Automated nightly Linux cron health checks and structured JSON logging for 4 internal services", verification: "verified", note: "", archived: false, position: 2 },
        ],
      },
      {
        id: "11111111-1111-1111-1111-111111111103",
        kind: "project",
        title: "Full-Stack Telemetry Portal",
        organization: "Student Aerospace Team",
        role: "Software Subteam Member",
        location: "Calgary, AB",
        startDate: new Date("2024-09-01T00:00:00Z"),
        endDate: new Date("2025-04-01T00:00:00Z"),
        isCurrent: false,
        description: "Student team project streaming rocket ground-station telemetry.",
        technologies: ["TypeScript", "React", "Next.js", "Node.js", "PostgreSQL", "WebSockets"],
        source: "manual",
        accomplishments: [
          { id: "a-fs-1", text: "Built a TypeScript and React live telemetry dashboard consuming WebSocket frames at 20 Hz", verification: "verified", note: "", archived: false, position: 0 },
          { id: "a-fs-2", text: "Implemented a Node.js ingestion service persisting flight packets into PostgreSQL with REST query endpoints", verification: "verified", note: "", archived: false, position: 1 },
          { id: "a-fs-3", text: "Work in progress: adding replay export for competition judges", verification: "needs_verification", note: "Incomplete feature", archived: false, position: 2 },
        ],
      },
      {
        id: "11111111-1111-1111-1111-111111111104",
        kind: "project",
        title: "Predictive Anomaly Classifier",
        organization: "Academic Coursework",
        role: "Student Researcher",
        location: "Calgary, AB",
        startDate: new Date("2025-01-01T00:00:00Z"),
        endDate: new Date("2025-04-15T00:00:00Z"),
        isCurrent: false,
        description: "Academic ML project on sensor time-series classification.",
        technologies: ["Python", "PyTorch", "scikit-learn", "Pandas", "NumPy"],
        source: "manual",
        accomplishments: [
          { id: "a-ml-1", text: "Trained PyTorch and scikit-learn classifiers on 12,000 labeled sensor windows using Pandas feature pipelines", verification: "verified", note: "", archived: false, position: 0 },
          { id: "a-ml-2", text: "Evaluated precision-recall tradeoffs across 5 cross-validation folds in reproducible Python notebooks", verification: "verified", note: "", archived: false, position: 1 },
        ],
      },
      {
        id: "11111111-1111-1111-1111-111111111105",
        kind: "education",
        title: "BSc Software Engineering",
        organization: "Example University",
        role: null,
        location: "Calgary, AB",
        startDate: new Date("2022-09-01T00:00:00Z"),
        endDate: new Date("2027-05-01T00:00:00Z"),
        isCurrent: false,
        description: "Co-op program in Software Engineering.",
        technologies: [],
        source: "manual",
        accomplishments: [],
      },
    ],
    skills: [
      { skillId: "c", name: "C", category: "languages", verification: "user_confirmed" },
      { skillId: "cpp", name: "C++", category: "languages", verification: "user_confirmed" },
      { skillId: "python", name: "Python", category: "languages", verification: "user_confirmed" },
      { skillId: "typescript", name: "TypeScript", category: "languages", verification: "user_confirmed" },
      { skillId: "sql", name: "SQL", category: "languages", verification: "user_confirmed" },
      { skillId: "postgresql", name: "PostgreSQL", category: "databases", verification: "document_supported" },
      { skillId: "react", name: "React", category: "frameworks", verification: "document_supported" },
      { skillId: "nodejs", name: "Node.js", category: "frameworks", verification: "document_supported" },
      { skillId: "fastapi", name: "FastAPI", category: "frameworks", verification: "document_supported" },
      { skillId: "docker", name: "Docker", category: "devops", verification: "user_confirmed" },
      { skillId: "linux", name: "Linux", category: "systems", verification: "user_confirmed" },
      { skillId: "git", name: "Git", category: "tools", verification: "user_confirmed" },
      { skillId: "pytorch", name: "PyTorch", category: "ml", verification: "document_supported" },
      { skillId: "pandas", name: "Pandas", category: "ml", verification: "document_supported" },
      { skillId: "freertos", name: "FreeRTOS", category: "embedded", verification: "document_supported" },
      { skillId: "kubernetes", name: "Kubernetes", category: "devops", verification: "rejected" },
    ],
  };
}

const SPECS: { category: BenchmarkCategory; titles: string[]; skills: string[][]; preferred: string[]; gapSkill: string }[] = [
  {
    category: "embedded",
    titles: ["Embedded Firmware Intern", "Avionics Software Co-op", "RTOS Systems Intern", "Hardware Interface Engineer Intern", "Firmware Test & Embedded Co-op"],
    skills: [["C", "C++", "FreeRTOS"], ["C", "STM32", "SPI"], ["C++", "CAN", "Linux"], ["C", "Git", "Python"], ["C", "C++", "pytest"]],
    preferred: ["DMA", "Kubernetes", "FPGA"],
    gapSkill: "Verilog",
  },
  {
    category: "general_swe",
    titles: ["Software Engineering Intern", "Junior Software Developer Co-op", "Software Engineer New Grad", "Platform Software Intern", "Core Applications Co-op"],
    skills: [["Python", "TypeScript", "SQL"], ["C++", "Python", "Git"], ["TypeScript", "PostgreSQL", "Docker"], ["Python", "React", "Linux"], ["C++", "Docker", "REST"]],
    preferred: ["CI/CD", "Kubernetes"],
    gapSkill: "Kubernetes",
  },
  {
    category: "ml",
    titles: ["Machine Learning Intern", "Applied ML Co-op", "AI/ML Engineering New Grad", "Data Science & ML Intern", "Telemetry ML Intern"],
    skills: [["Python", "PyTorch", "Pandas"], ["Python", "scikit-learn", "NumPy"], ["PyTorch", "SQL", "Python"], ["Python", "Pandas", "Docker"], ["PyTorch", "NumPy", "Git"]],
    preferred: ["TensorFlow", "Spark"],
    gapSkill: "CUDA",
  },
  {
    category: "backend",
    titles: ["Backend Engineering Intern", "API Platform Co-op", "Distributed Backend New Grad", "Python Backend Intern", "Data Services Backend Co-op"],
    skills: [["Python", "PostgreSQL", "FastAPI"], ["PostgreSQL", "Docker", "SQL"], ["Node.js", "TypeScript", "PostgreSQL"], ["Python", "Linux", "REST"], ["FastAPI", "Docker", "Git"]],
    preferred: ["Kubernetes", "Redis"],
    gapSkill: "Kafka",
  },
  {
    category: "fullstack",
    titles: ["Full-Stack Developer Intern", "Web Platform Co-op", "Product Engineering New Grad", "Full-Stack TypeScript Intern", "Application Developer Co-op"],
    skills: [["TypeScript", "React", "Node.js"], ["React", "Next.js", "PostgreSQL"], ["TypeScript", "PostgreSQL", "Docker"], ["React", "Python", "REST"], ["Node.js", "SQL", "Git"]],
    preferred: ["GraphQL", "Terraform"],
    gapSkill: "GraphQL",
  },
  {
    category: "data",
    titles: ["Data Engineering Intern", "ETL Pipeline Co-op", "Analytics Engineering New Grad", "Data Platform Intern", "Database Systems Co-op"],
    skills: [["Python", "SQL", "PostgreSQL"], ["Python", "Pandas", "Docker"], ["SQL", "FastAPI", "Linux"], ["Python", "PostgreSQL", "Git"], ["Pandas", "NumPy", "SQL"]],
    preferred: ["Spark", "Snowflake"],
    gapSkill: "Snowflake",
  },
  {
    category: "systems",
    titles: ["Systems Software Intern", "Linux Platform Co-op", "Infrastructure Systems New Grad", "Low-Level Systems Intern", "Performance Systems Co-op"],
    skills: [["C", "C++", "Linux"], ["Python", "Linux", "Docker"], ["C++", "Git", "SQL"], ["C", "FreeRTOS", "Linux"], ["C++", "Python", "Docker"]],
    preferred: ["Rust", "eBPF"],
    gapSkill: "Rust",
  },
  {
    category: "automation",
    titles: ["Test & Automation Engineering Intern", "Build & QA Automation Co-op", "HIL Automation New Grad", "DevOps & Automation Intern", "Release Engineering Co-op"],
    skills: [["Python", "Linux", "Docker"], ["Python", "Git", "C++"], ["Docker", "PostgreSQL", "Python"], ["Linux", "Git", "FastAPI"], ["Python", "C", "pytest"]],
    preferred: ["Jenkins", "Kubernetes"],
    gapSkill: "Terraform",
  },
];

function makePosting(category: BenchmarkCategory, idx: number, title: string, reqSkills: string[], preferred: string[], gapSkill: string, holdout = false): BenchmarkPosting {
  const seniority = idx % 3 === 0 ? "intern" : idx % 3 === 1 ? "coop" : "new_grad";
  const reqLines = [
    `Currently enrolled in or graduating with a Bachelor's degree in Software Engineering or Computer Science.`,
    `Demonstrated experience with ${reqSkills.join(", ")}.`,
    `Exposure to ${gapSkill} in production systems.`,
  ];
  const prefLines = [`Familiarity with ${preferred[idx % preferred.length]} is an asset.`];
  const description = [
    `${title} at SynthCorp (${category}).`,
    "",
    "Requirements:",
    ...reqLines.map((l) => `- ${l}`),
    "",
    "Preferred:",
    ...prefLines.map((l) => `- ${l}`),
    "",
    "Responsibilities:",
    `- Build, test, and maintain reliable software using ${reqSkills[0]} and ${reqSkills[1]}.`,
  ].join("\n");
  return {
    id: `bench-${holdout ? "holdout-" : ""}${category}-${idx + 1}`,
    category,
    seniority,
    holdout,
    job: {
      id: `job-${holdout ? "holdout-" : ""}${category}-${idx + 1}`,
      title,
      company: "SynthCorp",
      description,
      responsibilities: [`Build and test software using ${reqSkills[0]} and ${reqSkills[1]}.`],
      qualifications: [...reqLines, ...prefLines],
      postingUrl: "https://boards.greenhouse.io/synthcorp/jobs/1",
      hash: `hash-${holdout ? "h-" : ""}${category}-${idx + 1}`,
      locations: "Calgary, AB",
    },
  };
}

export const BENCHMARK_POSTINGS: BenchmarkPosting[] = SPECS.flatMap((s) =>
  s.titles.map((title, idx) => makePosting(s.category, idx, title, s.skills[idx], s.preferred, s.gapSkill, false)),
);

export const HOLDOUT_POSTINGS: BenchmarkPosting[] = [
  makePosting("embedded", 0, "Holdout Flight Software Co-op", ["C", "C++", "CAN"], ["RTOS"], "DO-178C", true),
  makePosting("backend", 1, "Holdout Services Engineer Intern", ["Python", "PostgreSQL", "Docker"], ["Redis"], "gRPC", true),
  makePosting("ml", 2, "Holdout Sensor ML Intern", ["Python", "PyTorch", "NumPy"], ["ONNX"], "Triton", true),
  makePosting("fullstack", 3, "Holdout Telemetry Web Co-op", ["TypeScript", "React", "PostgreSQL"], ["WebSockets"], "Remix", true),
];
