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

// ---------------------------------------------------------------------------
// M12 benchmark (Resume Intelligence quality): one evidence-rich synthetic
// candidate and realistic postings with mandatory gaps, alternatives ("A or B")
// and preferred items. Synthetic only; no real person, employer or posting.
// ---------------------------------------------------------------------------

const acc = (id: string, text: string, verification: "verified" | "needs_verification" | "unverified" = "verified", note = "") => ({ id, text, verification, note, archived: false, position: 0 });
const exp = (id: string, kind: "employment" | "project" | "education" | "training", title: string, organization: string | null, role: string | null, start: string, end: string | null, description: string, technologies: string[], accomplishments: ReturnType<typeof acc>[], source: "manual" | "project_builder" = "manual") => ({
  id, kind, title, organization, role, location: "Calgary, AB", startDate: new Date(start), endDate: end ? new Date(end) : null, isCurrent: false, description, technologies, source,
  accomplishments: accomplishments.map((a, i) => ({ ...a, position: i })),
});

export function richBenchmarkEvidence(): Evidence {
  return {
    userId: "u-benchmark-m12",
    header: { name: "Riley Chen", headline: "Computer Engineering Student", email: "riley.chen@example.com", phone: "+1 587 555 0199", location: "Calgary, AB", links: [{ label: "GitHub", url: "https://github.com/rileychen-example" }] },
    summary: "Computer engineering student with internship experience in embedded firmware and backend services, plus team projects in avionics, data and infrastructure.",
    awards: [
      { text: "Dean's Honour List, Example Polytechnic University (2023, 2024)", verification: "verified" },
      { text: "Best Avionics Design, Western Student Rocketry Challenge", verification: "needs_verification", note: "Confirm award title." },
    ],
    letterPreferences: {}, masterVersion: 7, hash: "bench-m12-master-v1",
    experiences: [
      exp("22222222-0000-0000-0000-000000000001", "employment", "Firmware Engineering Intern", "Northern Avionics Inc.", "Firmware Engineering Intern", "2025-05-01T00:00:00Z", "2025-12-19T00:00:00Z",
        "Eight-month internship on the flight-data recorder team, writing and testing STM32 firmware.", ["C", "C++", "STM32", "FreeRTOS", "CAN", "SPI", "I2C", "Python", "pytest", "Git", "Jira"], [
          acc("m12-fw-1", "Wrote DMA-driven SPI and I2C drivers in C for STM32F4 sensor boards under FreeRTOS, freeing about 18% of CPU time previously spent polling"),
          acc("m12-fw-2", "Designed a CAN message scheduler with priority queues that removed dropped frames at 1 Mbit/s bus load in bench tests"),
          acc("m12-fw-3", "Built a pytest-driven hardware-in-the-loop rig that flashed builds and replayed recorded CAN traffic, catching 6 regressions before release"),
          acc("m12-fw-4", "Profiled power draw with a bench supply and logic analyzer, then moved idle tasks to tickless sleep, extending logger runtime from 9 to 13 hours on the test battery"),
          acc("m12-fw-5", "Implemented a CRC-checked dual-bank bootloader update path and documented the recovery procedure for the test team"),
          acc("m12-fw-6", "Reviewed 40+ merge requests and added static analysis (cppcheck) to the team's GitLab CI pipeline"),
        ]),
      exp("22222222-0000-0000-0000-000000000002", "employment", "Software Developer Co-op", "Prairie Grid Analytics", "Software Developer Co-op", "2024-01-08T00:00:00Z", "2024-08-30T00:00:00Z",
        "Eight-month co-op on the platform team building data APIs for utility customers.", ["Python", "FastAPI", "PostgreSQL", "Docker", "GitHub Actions", "AWS", "Redis", "Linux"], [
          acc("m12-be-1", "Built FastAPI services exposing meter-reading data from PostgreSQL, with pagination and role-based access for 3 customer portals"),
          acc("m12-be-2", "Rewrote slow reporting queries with composite indexes and materialized views, cutting the p95 dashboard load time from 4.2 s to 0.9 s"),
          acc("m12-be-3", "Containerized 4 services with Docker and added GitHub Actions pipelines running unit and integration tests on every pull request"),
          acc("m12-be-4", "Deployed the services to AWS ECS with S3-backed exports and CloudWatch alarms; wrote the on-call runbook used by the team"),
          acc("m12-be-5", "Added Redis caching for repeated tariff lookups, reducing database reads on that endpoint by roughly 70%"),
          acc("m12-be-6", "Wrote a Python ETL job that validated and loaded 2 million daily meter readings, flagging malformed rows for review"),
        ]),
      exp("22222222-0000-0000-0000-000000000003", "employment", "Teaching Assistant, Data Structures and Algorithms", "Example Polytechnic University", "Teaching Assistant", "2023-09-05T00:00:00Z", "2023-12-15T00:00:00Z",
        "Part-time teaching assistant for a second-year course.", ["Java", "C++"], [
          acc("m12-ta-1", "Led weekly labs for 35 students on trees, graphs and hashing, and wrote autograder tests for 4 assignments"),
        ]),
      exp("22222222-0000-0000-0000-000000000004", "project", "Flight Computer and Telemetry", "Polytechnic Rocketry Team", "Avionics Lead", "2023-09-01T00:00:00Z", "2025-04-30T00:00:00Z",
        "Student team; led a five-person avionics subteam for two competition seasons.", ["C++", "STM32", "Python", "LoRa", "KiCad"], [
          acc("m12-rk-1", "Led a 5-person avionics subteam through two competition seasons, owning the flight computer firmware and integration schedule"),
          acc("m12-rk-2", "Implemented an extended Kalman filter fusing barometer and IMU data for apogee detection, validated in simulation against 12 recorded flights"),
          acc("m12-rk-3", "Built a LoRa telemetry link and Python ground-station decoder that streamed altitude and state data at 10 Hz during launches"),
          acc("m12-rk-4", "Designed the flight computer's power and sensor board in KiCad with the electrical subteam", "needs_verification", "Confirm personal share of the PCB work."),
        ]),
      exp("22222222-0000-0000-0000-000000000005", "project", "Telemetry Dashboard", "Personal project", null, "2024-09-01T00:00:00Z", "2025-01-31T00:00:00Z",
        "Web dashboard for replaying and annotating rocket flight logs.", ["TypeScript", "React", "Node.js", "PostgreSQL", "WebSockets"], [
          acc("m12-wd-1", "Built a React and TypeScript dashboard that replays flight logs over WebSockets with synchronized charts and event markers"),
          acc("m12-wd-2", "Wrote a Node.js ingestion API storing parsed logs in PostgreSQL, with integration tests in Jest"),
        ]),
      exp("22222222-0000-0000-0000-000000000006", "project", "Sensor Anomaly Detection", "Machine Learning course project", null, "2025-01-06T00:00:00Z", "2025-04-15T00:00:00Z",
        "Course project with two teammates on detecting faults in industrial sensor data.", ["Python", "PyTorch", "scikit-learn", "pandas", "NumPy", "SQL"], [
          acc("m12-ml-1", "Trained an LSTM autoencoder in PyTorch on 400k sensor windows to flag faults, beating an isolation-forest baseline on F1 (0.81 vs 0.67)"),
          acc("m12-ml-2", "Built the pandas feature pipeline and SQL extraction queries, and tracked experiments in reproducible notebooks"),
          acc("m12-ml-3", "Presented error analysis showing most false positives came from sensor recalibration events"),
        ]),
      exp("22222222-0000-0000-0000-000000000007", "project", "Homelab Kubernetes Cluster", "Personal project", null, "2024-10-01T00:00:00Z", null,
        "Three-node home cluster used to learn infrastructure tooling.", ["Kubernetes", "k3s", "Helm", "Prometheus", "Grafana", "Linux", "Bash", "GitHub Actions"], [
          acc("m12-k8-1", "Run a 3-node k3s cluster on Linux with Helm-managed services, Prometheus metrics and Grafana dashboards"),
          acc("m12-k8-2", "Automated image builds and rolling deploys with GitHub Actions and Bash scripts, including a rollback step"),
        ]),
      exp("22222222-0000-0000-0000-000000000008", "project", "Replicated Key-Value Store", "Distributed Systems course project", null, "2025-09-08T00:00:00Z", "2025-12-05T00:00:00Z",
        "Course project implementing Raft.", ["Go", "gRPC"], [
          acc("m12-kv-1", "Implemented Raft leader election and log replication in Go with gRPC, passing the course's partition and crash tests"),
          acc("m12-kv-2", "Added snapshotting that bounded log growth during a 50k-operation soak test"),
        ]),
      exp("22222222-0000-0000-0000-000000000009", "project", "Autonomous Rover Navigation", "AI-assisted Project Builder draft", null, "2025-06-01T00:00:00Z", null,
        "Unreviewed AI-assisted project draft.", ["ROS"], [acc("m12-pb-1", "Implemented SLAM navigation on a ROS rover", "unverified")], "project_builder"),
      exp("22222222-0000-0000-0000-000000000010", "education", "BSc Computer Engineering", "Example Polytechnic University", null, "2022-09-01T00:00:00Z", "2027-04-30T00:00:00Z",
        "Co-op stream.", [], []),
    ],
    skills: [
      ...["c", "cpp", "python", "java", "go", "typescript", "sql", "bash"].map((skillId) => ({ skillId, name: skillId === "cpp" ? "C++" : skillId === "sql" ? "SQL" : skillId === "bash" ? "Bash" : skillId === "typescript" ? "TypeScript" : skillId === "go" ? "Go" : skillId.charAt(0).toUpperCase() + skillId.slice(1), category: "languages", verification: "user_confirmed" as const })),
      { skillId: "freertos", name: "FreeRTOS", category: "embedded", verification: "document_supported" },
      { skillId: "stm32", name: "STM32", category: "embedded", verification: "document_supported" },
      { skillId: "postgresql", name: "PostgreSQL", category: "databases", verification: "document_supported" },
      { skillId: "docker", name: "Docker", category: "devops", verification: "document_supported" },
      { skillId: "kubernetes", name: "Kubernetes", category: "devops", verification: "project_supported" },
      { skillId: "aws", name: "AWS", category: "cloud", verification: "document_supported" },
      { skillId: "pytorch", name: "PyTorch", category: "ml", verification: "project_supported" },
      { skillId: "react", name: "React", category: "frameworks", verification: "project_supported" },
      { skillId: "terraform", name: "Terraform", category: "devops", verification: "rejected" },
    ],
  } as Evidence;
}

const posting = (id: string, category: BenchmarkCategory, title: string, company: string, body: string[], seniority: BenchmarkPosting["seniority"] = "coop", holdout = false): BenchmarkPosting => {
  const description = body.join("\n");
  const section = (h: string) => { const i = body.findIndex((l) => l.startsWith(h)); if (i < 0) return []; const out: string[] = []; for (const l of body.slice(i + 1)) { if (!l.startsWith("- ")) break; out.push(l.slice(2)); } return out; };
  return { id, category, seniority, holdout, job: { id: `job-${id}`, title, company, description, responsibilities: section("What you will do"), qualifications: [...section("Must have"), ...section("Nice to have")], postingUrl: "https://jobs.example.com/synthetic", hash: `hash-${id}`, locations: "Calgary, AB" } };
};

/** Four diverse main postings (M12H phase 2). */
export const M12_POSTINGS: BenchmarkPosting[] = [
  posting("m12-embedded", "embedded", "Embedded Software Engineering Intern", "Synthetic Aerospace Systems", [
    "Join the flight controls software team building firmware for actuator controllers.", "",
    "What you will do:", "- Develop and test real-time firmware in C or C++ on ARM Cortex-M microcontrollers", "- Write drivers for SPI, I2C and CAN peripherals", "- Automate firmware verification with Python test frameworks", "",
    "Must have:", "- Programming in C or C++ for microcontrollers", "- Experience with an RTOS such as FreeRTOS or Zephyr", "- Debugging with oscilloscopes or logic analyzers", "- Familiarity with DO-178C or ISO 26262 safety processes", "",
    "Nice to have:", "- Hardware-in-the-loop testing", "- Rust", "- Experience with CAN bus",
  ], "intern"),
  posting("m12-backend", "backend", "Backend Software Developer Co-op", "Synthetic Payments Ltd.", [
    "Build the APIs behind our merchant platform.", "",
    "What you will do:", "- Design and build REST services and data models", "- Improve performance and reliability of production services", "- Write automated tests and participate in code review", "",
    "Must have:", "- Python, Java, or Go", "- SQL databases such as PostgreSQL or MySQL", "- Docker and Git", "- Experience with message queues such as Kafka or RabbitMQ", "",
    "Nice to have:", "- AWS", "- Redis", "- React or TypeScript for internal tools",
  ]),
  posting("m12-mldata", "ml", "Machine Learning and Data Engineering Intern", "Synthetic Energy Analytics", [
    "Help build models and pipelines that forecast grid demand.", "",
    "What you will do:", "- Build data pipelines that clean and validate sensor data", "- Train and evaluate machine learning models", "- Communicate results to engineers and analysts", "",
    "Must have:", "- Python with pandas and NumPy", "- PyTorch or TensorFlow", "- SQL", "- Experience with Spark or Databricks", "",
    "Nice to have:", "- Airflow", "- AWS", "- Time-series anomaly detection",
  ], "intern"),
  posting("m12-devops", "automation", "Cloud Infrastructure and DevOps Intern", "Synthetic Cloud Services", [
    "Support the platform team that runs our Kubernetes infrastructure.", "",
    "What you will do:", "- Maintain CI/CD pipelines and deployment automation", "- Operate Kubernetes clusters and observability tooling", "- Write scripts and runbooks for operations", "",
    "Must have:", "- Linux and scripting in Bash or Python", "- Docker and Kubernetes", "- CI/CD such as GitHub Actions or Jenkins", "- Infrastructure as code with Terraform or CloudFormation", "- AWS, Azure, or GCP", "",
    "Nice to have:", "- Prometheus and Grafana", "- Helm", "- On-call or incident experience",
  ], "intern"),
];

/** Held-out postings, run only if the main comparison is competitive and the budget allows. */
export const M12_HOLDOUT: BenchmarkPosting[] = [
  posting("m12-h-qa", "automation", "Test Automation Developer Co-op", "Synthetic Medical Devices", ["Must have:", "- Python test automation with pytest or Robot Framework", "- Linux", "- Selenium or Playwright", "", "Nice to have:", "- Hardware-in-the-loop testing", "- CAN bus"]),
  posting("m12-h-fullstack", "fullstack", "Full-Stack Developer Intern", "Synthetic Logistics", ["Must have:", "- TypeScript with React", "- Node.js REST APIs", "- PostgreSQL", "- GraphQL", "", "Nice to have:", "- Docker", "- WebSockets"], "intern"),
  posting("m12-h-systems", "systems", "Systems Software Intern", "Synthetic Storage", ["Must have:", "- C++ or Go", "- Distributed systems fundamentals (consensus, replication)", "- Linux", "", "Nice to have:", "- gRPC", "- Rust"], "intern"),
  posting("m12-h-data", "data", "Data Engineering Co-op", "Synthetic Retail", ["Must have:", "- Python and SQL", "- ETL pipeline development", "- Airflow or Dagster", "", "Nice to have:", "- AWS", "- dbt"]),
  posting("m12-h-sre", "automation", "Site Reliability Engineering Intern", "Synthetic Streaming", ["Must have:", "- Linux and Bash", "- Kubernetes", "- Prometheus or Datadog", "- Go or Python", "", "Nice to have:", "- Incident response", "- Terraform"], "intern"),
  posting("m12-h-robotics", "embedded", "Robotics Software Intern", "Synthetic Robotics", ["Must have:", "- C++", "- ROS or ROS 2", "- Sensor fusion or state estimation", "", "Nice to have:", "- Python", "- Embedded Linux"], "intern"),
  posting("m12-h-mobile", "general_swe", "Mobile Developer Co-op", "Synthetic Fitness", ["Must have:", "- Kotlin or Swift", "- REST APIs", "- Git", "", "Nice to have:", "- TypeScript", "- CI/CD"]),
  posting("m12-h-firmware-test", "embedded", "Firmware Test Engineer Co-op", "Synthetic Power Electronics", ["Must have:", "- Python", "- Embedded C", "- Lab instruments such as oscilloscopes", "", "Nice to have:", "- Hardware-in-the-loop testing", "- Jenkins"]),
];
