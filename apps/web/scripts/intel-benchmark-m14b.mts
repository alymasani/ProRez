/**
 * M14B Cross-Job Benchmark (C2):
 * Deterministic comparison (0 paid AI calls) of:
 *   OLD path: baseResume() -> evidencePack(current) -> planResume()
 *   NEW path: independentEvidencePack() -> planFreshResume() -> assembleFreshResume()
 * across 6 distinct job families + 1 similar-role control pair, using ONE shared
 * multi-domain master evidence record and REAL Chromium PDF rendering/measurement.
 *
 * Run: cd apps/web && npx tsx scripts/intel-benchmark-m14b.mts
 */
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { evidencePack, independentEvidencePack } from "../lib/intelligence/evidence";
import { assembleFreshResume, type FreshResumeOutput } from "../lib/intelligence/fresh-generation";
import { interpretJob } from "../lib/intelligence/job";
import { renderAndMeasure } from "../lib/intelligence/pipeline";
import { evidenceInventory, planFreshResume, planResume, retentionLedger, type ResumePlan } from "../lib/intelligence/plan";
import { contentHash, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { layoutMetrics } from "../lib/intelligence/review";
import { defaultFormat } from "../lib/studio/format";
import { baseResume, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer } from "../lib/studio/pdf";
import { skillMentions } from "../lib/recommend/engine";
import type { JobContext } from "../lib/studio/proposals";

const d = (iso: string) => new Date(`${iso}T00:00:00Z`);

function benchmarkEvidence(): Evidence {
  return {
    userId: "bench-user",
    masterVersion: 1,
    hash: "bench-ev-hash-v1",
    header: {
      name: "Jordan Patel",
      headline: "Software Engineering Student",
      email: "jordan.patel@example.com",
      phone: "+1 403 555 0199",
      location: "Calgary, AB",
      links: [{ label: "GitHub", url: "https://github.com/jordanpatel" }],
    },
    summary: "Generic all-purpose master summary covering software, data, embedded, and web projects.",
    awards: [
      { text: "NSERC Undergraduate Student Research Award 2025", verification: "verified" },
      { text: "Dean's List 2024–2025", verification: "verified" },
    ],
    letterPreferences: {},
    skills: [
      "Python", "SQL", "PostgreSQL", "Apache Spark", "dbt", "Airflow", "Snowflake",
      "C", "C++", "FreeRTOS", "STM32", "CAN Bus", "SPI", "I2C",
      "Go", "Java", "gRPC", "Redis", "Kafka", "REST API",
      "PyTorch", "scikit-learn", "ONNX", "CUDA", "NumPy", "Pandas",
      "Docker", "Kubernetes", "Terraform", "GitHub Actions", "AWS", "Prometheus", "Linux",
      "TypeScript", "React", "Next.js", "Node.js", "Tailwind CSS", "GraphQL",
    ].map((name, i) => ({ skillId: `sk-${i}`, name, category: "technical", verification: "user_confirmed" as const })),
    experiences: [
      {
        id: "exp-edu",
        kind: "education",
        title: "BSc Software Engineering (Co-op)",
        organization: "University of Calgary",
        role: "BSc Software Engineering",
        location: "Calgary, AB",
        startDate: d("2022-09-01"),
        endDate: d("2027-05-31"),
        isCurrent: false,
        description: "",
        technologies: [],
        source: "manual",
        accomplishments: [
          { id: "acc-edu-dup", text: "Expected Graduation: May 2027", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-edu-gpa", text: "GPA 3.91/4.00; coursework in Operating Systems, Distributed Systems, Databases, and Machine Learning", verification: "verified", note: "", archived: false, position: 1 },
        ],
      },
      {
        id: "exp-grid",
        kind: "employment",
        title: "Software & Data Engineering Intern",
        organization: "GridScale Energy",
        role: "Software & Data Engineering Intern",
        location: "Calgary, AB",
        startDate: d("2025-05-01"),
        endDate: d("2025-08-31"),
        isCurrent: false,
        description: "Production telemetry pipelines, backend ingestion services, and CI/CD infrastructure.",
        technologies: ["Python", "PostgreSQL", "Apache Spark", "dbt", "Airflow", "Go", "Docker", "AWS"],
        source: "manual",
        accomplishments: [
          { id: "acc-g1", text: "Re-architected Python and PostgreSQL batch ETL pipelines with range partitioning, cutting daily runtime from 48 minutes to 5 minutes across 18M smart-meter rows", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-g2", text: "Built 22 incremental dbt transformation models orchestrated with Airflow DAGs and automated data-quality assertions serving 6 analytics teams", verification: "verified", note: "", archived: false, position: 1 },
          { id: "acc-g3", text: "Implemented a Go gRPC ingestion microservice buffering 12k telemetry events/sec into Kafka with p99 latency under 18 ms", verification: "verified", note: "", archived: false, position: 2 },
          { id: "acc-g4", text: "Containerized 4 internal services with Docker and GitHub Actions CI/CD deploying to AWS ECS, cutting release lead time from 2 days to 20 minutes", verification: "verified", note: "", archived: false, position: 3 },
          { id: "acc-g5", text: "Built an Apache Spark aggregation job computing hourly load forecasts over 120 GB/day of historical substation telemetry", verification: "verified", note: "", archived: false, position: 4 },
        ],
      },
      {
        id: "exp-lab",
        kind: "employment",
        title: "Undergraduate Research Assistant",
        organization: "Autonomous Systems Lab",
        role: "Undergraduate Research Assistant",
        location: "Calgary, AB",
        startDate: d("2024-05-01"),
        endDate: d("2024-08-31"),
        isCurrent: false,
        description: "Applied ML perception models and embedded inference pipelines.",
        technologies: ["Python", "PyTorch", "ONNX", "CUDA", "C++", "Linux"],
        source: "manual",
        accomplishments: [
          { id: "acc-l1", text: "Trained a PyTorch object-detection model on 45k labeled aerial frames, improving mAP@0.5 from 0.71 to 0.86 through hard-negative mining", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-l2", text: "Quantized PyTorch weights to INT8 ONNX Runtime on CUDA hardware, reducing inference latency from 64 ms to 14 ms per frame", verification: "verified", note: "", archived: false, position: 1 },
          { id: "acc-l3", text: "Wrote a C++ Linux data-capture daemon logging synchronized LiDAR and IMU streams at 200 Hz with zero dropped frames", verification: "verified", note: "", archived: false, position: 2 },
          { id: "acc-l4", text: "Automated experiment tracking and evaluation splits in Python and scikit-learn across 30 model configurations", verification: "verified", note: "", archived: false, position: 3 },
        ],
      },
      {
        id: "exp-rocketry",
        kind: "project",
        title: "Avionics Flight Computer Firmware",
        organization: "University Rocketry Team",
        role: "Avionics Firmware Lead",
        location: "Calgary, AB",
        startDate: d("2024-09-01"),
        endDate: null,
        isCurrent: true,
        description: "STM32 real-time flight control, telemetry, and hardware-in-the-loop verification.",
        technologies: ["C", "C++", "FreeRTOS", "STM32", "CAN Bus", "SPI", "I2C"],
        source: "manual",
        accomplishments: [
          { id: "acc-r1", text: "Engineered deterministic FreeRTOS firmware in C/C++ on STM32 microcontrollers sampling SPI/I2C IMU and barometer sensors at 1 kHz with 0.2 ms jitter", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-r2", text: "Implemented CAN Bus packet framing, arbitration, and CRC-16 fault recovery across 4 avionics nodes validated in 12 static fire tests", verification: "verified", note: "", archived: false, position: 1 },
          { id: "acc-r3", text: "Cut flash and SRAM usage by 31% using zero-allocation ring buffers and DMA transfers for SD card telemetry logging", verification: "verified", note: "", archived: false, position: 2 },
        ],
      },
      {
        id: "exp-k8s-proj",
        kind: "project",
        title: "Multi-Cluster Observability & GitOps Platform",
        organization: "Personal Project",
        role: "Author",
        location: "",
        startDate: d("2025-01-01"),
        endDate: d("2025-04-30"),
        isCurrent: false,
        description: "Infrastructure-as-code Kubernetes platform with automated monitoring and blue-green rollouts.",
        technologies: ["Terraform", "Kubernetes", "Docker", "Prometheus", "AWS", "GitHub Actions", "Linux"],
        source: "manual",
        accomplishments: [
          { id: "acc-k1", text: "Provisioned reproducible AWS EKS Kubernetes clusters and VPC networking using modular Terraform state with automated drift detection", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-k2", text: "Built Prometheus alerting rules and canary rollback pipelines in GitHub Actions reducing simulated MTTR from 14 minutes to 90 seconds", verification: "verified", note: "", archived: false, position: 1 },
          { id: "acc-k3", text: "Hardened Linux container images with multi-stage Docker builds, shrinking image sizes by 68% and eliminating critical CVEs", verification: "verified", note: "", archived: false, position: 2 },
        ],
      },
      {
        id: "exp-fullstack",
        kind: "project",
        title: "CourseFlow Collaborative Schedule Planner",
        organization: "Personal Project",
        role: "Full-Stack Developer",
        location: "",
        startDate: d("2024-09-01"),
        endDate: d("2025-03-01"),
        isCurrent: false,
        description: "Full-stack TypeScript/React web app serving 1,400 university students.",
        technologies: ["TypeScript", "React", "Next.js", "Node.js", "PostgreSQL", "Tailwind CSS", "GraphQL"],
        source: "manual",
        accomplishments: [
          { id: "acc-f1", text: "Built a Next.js, React, and TypeScript course-scheduling web application used by 1,400 students with 98 Lighthouse accessibility score", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-f2", text: "Designed a Node.js GraphQL and PostgreSQL API with optimistic UI updates and Redis query caching, cutting p95 search latency from 420 ms to 55 ms", verification: "verified", note: "", archived: false, position: 1 },
          { id: "acc-f3", text: "Implemented accessible responsive components in Tailwind CSS with end-to-end Playwright regression coverage across 24 user flows", verification: "verified", note: "", archived: false, position: 2 },
        ],
      },
      {
        id: "exp-distkv",
        kind: "project",
        title: "Raft Distributed Key-Value Store",
        organization: "Systems Course Project",
        role: "Lead Developer",
        location: "",
        startDate: d("2024-01-01"),
        endDate: d("2024-04-30"),
        isCurrent: false,
        description: "Fault-tolerant replicated state machine written in Go.",
        technologies: ["Go", "gRPC", "Redis", "REST API"],
        source: "manual",
        accomplishments: [
          { id: "acc-v1", text: "Implemented Raft leader election, log compaction, and snapshotting in Go over gRPC handling 9,500 ops/sec across a 5-node cluster", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-v2", text: "Verified linearizability under simulated network partitions and node crashes using a deterministic chaos harness of 80 test scenarios", verification: "verified", note: "", archived: false, position: 1 },
        ],
      },
      {
        id: "exp-transit",
        kind: "project",
        title: "TransitPulse Real-Time Analytics Warehouse",
        organization: "Personal Project",
        role: "Creator",
        location: "",
        startDate: d("2025-02-01"),
        endDate: d("2025-04-01"),
        isCurrent: false,
        description: "Streaming transit ingestion and dbt analytics project.",
        technologies: ["Python", "PostgreSQL", "dbt", "Snowflake", "Pandas"],
        source: "manual",
        accomplishments: [
          { id: "acc-t1", text: "Built a Python GTFS-RT ingestion pipeline streaming 300k daily vehicle positions into PostgreSQL and Snowflake with automated schema checks", verification: "verified", note: "", archived: false, position: 0 },
          { id: "acc-t2", text: "Modeled route delay metrics in dbt and Pandas surfacing top-10 bottleneck corridors across 45 transit routes", verification: "verified", note: "", archived: false, position: 1 },
        ],
      },
    ],
  };
}

const mkJob = (id: string, title: string, company: string, description: string, qualifications: string[]): JobContext => ({
  id, title, company, description, qualifications, responsibilities: [], locations: "Remote", postingUrl: `https://jobs.example.com/${id}`, hash: `hash-${id}`,
});

const JOBS: JobContext[] = [
  mkJob("embedded", "Embedded Firmware Engineering Intern", "AeroDynamics", "Design real-time embedded firmware for STM32 flight controllers.\nRequired: C, C++, FreeRTOS, STM32, SPI, I2C, CAN Bus.\nPreferred: DMA, hardware-in-the-loop testing, Linux.", ["C", "C++", "FreeRTOS", "STM32", "CAN Bus", "SPI", "I2C"]),
  mkJob("backend", "Backend Software Engineering Intern", "CloudScale Systems", "Build high-throughput distributed backend services.\nRequired: Go, gRPC, PostgreSQL, Kafka, REST API, distributed systems.\nPreferred: Redis, Docker, Linux.", ["Go", "gRPC", "PostgreSQL", "Kafka", "REST API", "Redis"]),
  mkJob("data_eng", "Data Engineering Intern", "Rivian", "Build scalable batch and streaming ETL pipelines and analytics warehouses.\nRequired: Python, SQL, PostgreSQL, Apache Spark, dbt, Airflow.\nPreferred: Snowflake, data quality testing, Pandas.", ["Python", "SQL", "PostgreSQL", "Apache Spark", "dbt", "Airflow", "Snowflake"]),
  mkJob("ml", "Machine Learning Engineering Intern", "VisionAI Labs", "Train and optimize computer vision deep learning models for edge deployment.\nRequired: Python, PyTorch, CUDA, ONNX, scikit-learn.\nPreferred: C++, Linux, model quantization, experiment tracking.", ["Python", "PyTorch", "CUDA", "ONNX", "scikit-learn", "C++"]),
  mkJob("devops", "DevOps & Cloud Platform Intern", "InfraCore", "Automate cloud infrastructure, Kubernetes clusters, and CI/CD delivery.\nRequired: Kubernetes, Terraform, Docker, AWS, GitHub Actions, Linux.\nPreferred: Prometheus, Go, container security.", ["Kubernetes", "Terraform", "Docker", "AWS", "GitHub Actions", "Linux", "Prometheus"]),
  mkJob("fullstack", "Full-Stack Software Engineering Intern", "ProductCraft", "Build modern responsive web applications and APIs.\nRequired: TypeScript, React, Next.js, Node.js, PostgreSQL, GraphQL.\nPreferred: Tailwind CSS, Redis, Playwright testing.", ["TypeScript", "React", "Next.js", "Node.js", "PostgreSQL", "GraphQL", "Tailwind CSS"]),
  // Control similar-role job to verify legitimate overlap with data_eng
  mkJob("data_eng_2", "Data Platform Engineering Intern", "TelemetryWorks", "Develop reliable ETL data pipelines, warehouse models, and orchestration workflows.\nRequired: Python, SQL, PostgreSQL, dbt, Airflow, Apache Spark.\nPreferred: Snowflake, data testing.", ["Python", "SQL", "PostgreSQL", "dbt", "Airflow", "Apache Spark"]),
];

/** Deterministic plan-to-FreshResumeOutput synthesizer (0 LLM calls) to benchmark clean-slate retrieval/planning/assembly/layout. */
function synthesizeFromPlan(
  plan: ResumePlan,
  evidence: Evidence,
  aliases: ReturnType<typeof independentEvidencePack>["aliases"],
  job: JobContext,
  jobSkills: string[],
): FreshResumeOutput {
  const byExp = new Map<string, typeof plan.selected>();
  for (const item of plan.selected) {
    const list = byExp.get(item.experienceId) ?? [];
    list.push(item);
    byExp.set(item.experienceId, list);
  }
  const expById = new Map(evidence.experiences.map((e) => [e.id, e]));
  const orderedExpIds = [...byExp.keys()].sort((a, b) => {
    const sa = byExp.get(a)!.reduce((s, x) => s + x.score, 0);
    const sb = byExp.get(b)!.reduce((s, x) => s + x.score, 0);
    return sb - sa;
  });

  const jobLower = `${job.title} ${job.description}`.toLowerCase();
  const entries = orderedExpIds
    .map((expId) => {
      const ex = expById.get(expId);
      const eAlias = aliases.toAlias.get(expId);
      if (!ex || !eAlias || ["education", "certification", "training"].includes(ex.kind)) return null;
      const items = byExp.get(expId)!;
      const relevantTechs = ex.technologies.filter((t) => jobLower.includes(t.toLowerCase()));
      const technologies = (relevantTechs.length ? relevantTechs : ex.technologies).slice(0, 6);
      return {
        entry: eAlias,
        reason: `Top clean-slate evidence for ${job.title}`,
        technologies,
        bullets: items.map((it) => ({ text: it.text, sources: [it.alias!] })),
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  const hasExp = entries.some((e) => expById.get(aliases.toId.get(e.entry)!)?.kind === "employment");
  const hasProj = entries.some((e) => expById.get(aliases.toId.get(e.entry)!)?.kind !== "employment");
  // Domain-appropriate section ordering: projects before experience if top entry is a project (e.g. Embedded/DevOps/Full-Stack)
  const topKind = entries[0] ? expById.get(aliases.toId.get(entries[0].entry)!)?.kind : "employment";
  const sectionOrder: FreshResumeOutput["sectionOrder"] =
    topKind !== "employment" && hasProj
      ? (["education", "projects", ...(hasExp ? ["experience"] : []), "skills"] as FreshResumeOutput["sectionOrder"])
      : (["education", ...(hasExp ? ["experience"] : []), ...(hasProj ? ["projects"] : []), "skills"] as FreshResumeOutput["sectionOrder"]);

  const matchedSkills = evidence.skills
    .map((s) => s.name)
    .filter((name) => jobSkills.some((js) => js.toLowerCase() === name.toLowerCase()) || jobLower.includes(name.toLowerCase()));

  return {
    strategy: {
      roleFocus: `Target ${job.title} at ${job.company}`,
      lead: plan.selected.slice(0, 4).map((x) => x.alias!).filter(Boolean),
      excluded: [],
      spacePlan: `Clean-slate allocation using ${plan.capacityLines} lines.`,
      risks: [],
    },
    summary: { include: false, text: null, sources: [], reason: "Omitted for 1-page intern technical focus." },
    sectionOrder,
    entries,
    skills: matchedSkills.length ? [{ group: "Relevant Technical Skills", items: matchedSkills.slice(0, 14) }] : [],
    awards: [],
    gaps: [],
  };
}

function jaccard(a: Set<string>, b: Set<string>): number {
  const inter = [...a].filter((x) => b.has(x)).length;
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 1 : Math.round((inter / union) * 100);
}

interface RowResult {
  jobId: string;
  title: string;
  entries: string[];
  accIds: Set<string>;
  empBullets: number;
  projBullets: number;
  sectionOrder: string[];
  atsScore: number | null;
  blocking: number;
  pages: number;
  fillPct: number;
  freeLines: number | null;
  pdfRecall: number;
  retained: number;
  inventory: number;
}

async function run() {
  const ev = benchmarkEvidence();
  const fmt = defaultFormat("jakes");
  const renderer = await createChromiumRenderer();

  const oldRows: RowResult[] = [];
  const newRows: RowResult[] = [];

  try {
    for (const job of JOBS) {
      const interp = interpretJob(job);
      const jobText = [job.title, job.description, ...job.qualifications].join("\n");

      // --- OLD PATH: baseResume() + evidencePack(current) + planResume() ---
      const reqSkillIds = [...new Set(skillMentions(jobText).map((m) => m.skillId))];
      const oldContent: ResumeContent = baseResume(ev, reqSkillIds, 1);
      const oldPack = evidencePack(ev, interp, jobText, { current: oldContent, pageLimit: 1 });
      const oldInv = evidenceInventory({ evidence: ev, ranked: oldPack.ranked, aliases: oldPack.aliases, context: null, layout: fmt });
      const oldPlan = planResume(oldInv, oldContent, fmt, 1);
      const oldRender = await renderAndMeasure(oldContent, fmt, renderer, job.company);
      const oldAts = atsCompatibility({ content: oldContent, documentHash: contentHash(oldContent), job, evidence: ev, file: oldRender.measurement });
      const oldLedger = retentionLedger({ plan: oldPlan, first: oldContent, final: oldContent, renderedText: oldRender.measurement.text });
      const oldAcc = new Set(oldContent.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
      const oldPdfCheck = oldRender.measurement.checks.find((c) => c.id === "pdf_text");
      const oldLay = layoutMetrics(oldContent, fmt, oldRender.pages, oldRender.layout);
      oldRows.push({
        jobId: job.id,
        title: job.title,
        entries: oldContent.entries.filter((e) => e.section !== "education").map((e) => e.title),
        accIds: oldAcc,
        empBullets: oldContent.entries.filter((e) => e.section === "experience").reduce((s, e) => s + e.bullets.length, 0),
        projBullets: oldContent.entries.filter((e) => e.section === "projects").reduce((s, e) => s + e.bullets.length, 0),
        sectionOrder: oldContent.sectionOrder,
        atsScore: oldAts.score,
        blocking: blocking(guardResume(oldContent, ev)).length,
        pages: oldRender.pages,
        fillPct: Math.round(oldLay.targetFill * 100),
        freeLines: oldLay.freeLines,
        pdfRecall: oldPdfCheck?.status === "pass" ? 100 : 0,
        retained: oldLedger.counts.included + oldLedger.counts.not_planned_included,
        inventory: oldLedger.counts.inventory,
      });

      // --- NEW M14B PATH: independentEvidencePack() + planFreshResume() + assembleFreshResume() ---
      const newPack = independentEvidencePack(ev, interp, jobText, { pageLimit: 1 });
      const newInv = evidenceInventory({ evidence: ev, ranked: newPack.ranked, aliases: newPack.aliases, context: null, layout: fmt, job: interp, jobText });
      const newPlan = planFreshResume(newInv, ev, fmt, 1);
      const synth = synthesizeFromPlan(newPlan, ev, newPack.aliases, job, job.qualifications);
      const assembled = assembleFreshResume(synth, ev, newPack.aliases, 1);
      if (!assembled.ok) throw new Error(`Fresh assembly failed for ${job.id}: ${assembled.errors.join("; ")}`);
      const newContent = assembled.content;
      const newRender = await renderAndMeasure(newContent, fmt, renderer, job.company);
      const newAts = atsCompatibility({ content: newContent, documentHash: contentHash(newContent), job, evidence: ev, file: newRender.measurement });
      const newLedger = retentionLedger({ plan: newPlan, first: newContent, final: newContent, renderedText: newRender.measurement.text });
      const newAcc = new Set(newContent.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
      const newPdfCheck = newRender.measurement.checks.find((c) => c.id === "pdf_text");
      const newLay = layoutMetrics(newContent, fmt, newRender.pages, newRender.layout);
      newRows.push({
        jobId: job.id,
        title: job.title,
        entries: newContent.entries.filter((e) => e.section !== "education").map((e) => e.title),
        accIds: newAcc,
        empBullets: newContent.entries.filter((e) => e.section === "experience").reduce((s, e) => s + e.bullets.length, 0),
        projBullets: newContent.entries.filter((e) => e.section === "projects").reduce((s, e) => s + e.bullets.length, 0),
        sectionOrder: newContent.sectionOrder,
        atsScore: newAts.score,
        blocking: blocking(guardResume(newContent, ev)).length,
        pages: newRender.pages,
        fillPct: Math.round(newLay.targetFill * 100),
        freeLines: newLay.freeLines,
        pdfRecall: newPdfCheck?.status === "pass" ? 100 : 0,
        retained: newLedger.counts.included + newLedger.counts.not_planned_included,
        inventory: newLedger.counts.inventory,
      });
    }
  } finally {
    await renderer.close();
  }

  const distinct = (rows: RowResult[]) => rows.slice(0, 6);
  const avgPairwiseOverlap = (rows: RowResult[]) => {
    const dRows = distinct(rows);
    let sum = 0, n = 0;
    for (let i = 0; i < dRows.length; i++) {
      for (let j = i + 1; j < dRows.length; j++) {
        sum += jaccard(dRows[i].accIds, dRows[j].accIds);
        n++;
      }
    }
    return Math.round(sum / n);
  };

  console.log("=== M14B Cross-Job Benchmark (Deterministic Retrieval/Plan/Assembly + Real Chromium PDF Measurement, 0 Paid LLM Calls) ===\n");
  for (let i = 0; i < JOBS.length; i++) {
    const o = oldRows[i], n = newRows[i];
    console.log(`[${o.jobId}] ${o.title}`);
    console.log(`  OLD base-derived: entries=[${o.entries.join(", ")}] | bullets=${o.empBullets}emp+${o.projBullets}proj | order=${o.sectionOrder.join(">")} | ATS=${o.atsScore}% | pages=${o.pages} | fill=${o.fillPct}% | blocking=${o.blocking}`);
    console.log(`  NEW independent : entries=[${n.entries.join(", ")}] | bullets=${n.empBullets}emp+${n.projBullets}proj | order=${n.sectionOrder.join(">")} | ATS=${n.atsScore}% | pages=${n.pages} | fill=${n.fillPct}% | blocking=${n.blocking}`);
  }
  console.log("\n=== Aggregate Comparison (6 Distinct Job Families) ===");
  console.log(`  Avg pairwise accomplishment Jaccard overlap across 6 distinct jobs: OLD=${avgPairwiseOverlap(oldRows)}% vs NEW=${avgPairwiseOverlap(newRows)}%`);
  console.log(`  Similar-role control overlap (data_eng vs data_eng_2):              OLD=${jaccard(oldRows[2].accIds, oldRows[6].accIds)}% vs NEW=${jaccard(newRows[2].accIds, newRows[6].accIds)}%`);
  console.log(`  Avg ATS compatibility score (6 distinct jobs):                      OLD=${Math.round(distinct(oldRows).reduce((s, r) => s + (r.atsScore ?? 0), 0) / 6)}% vs NEW=${Math.round(distinct(newRows).reduce((s, r) => s + (r.atsScore ?? 0), 0) / 6)}%`);
  console.log(`  Avg measured PDF page fill (6 distinct jobs):                       OLD=${Math.round(distinct(oldRows).reduce((s, r) => s + r.fillPct, 0) / 6)}% vs NEW=${Math.round(distinct(newRows).reduce((s, r) => s + r.fillPct, 0) / 6)}%`);
  console.log(`  Total unsupported/blocking claims (all 7 runs):                     OLD=${oldRows.reduce((s, r) => s + r.blocking, 0)} vs NEW=${newRows.reduce((s, r) => s + r.blocking, 0)}`);
  console.log(`  Distinct section orders used across 6 jobs:                         OLD=${new Set(distinct(oldRows).map((r) => r.sectionOrder.join(">"))).size} vs NEW=${new Set(distinct(newRows).map((r) => r.sectionOrder.join(">"))).size}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
