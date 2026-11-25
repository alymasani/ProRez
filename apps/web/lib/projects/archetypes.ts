/**
 * Curated portfolio-project archetypes for the deterministic `local` planner
 * (Milestone 5B/5C). Each is a substantial engineering project, not a CRUD app,
 * with justified decisions, ordered milestones, acceptance criteria and tests.
 * Skill ids reference lib/skills/catalog.ts (checked by unit tests).
 */
export type Runtime = "node" | "python" | "go" | "rust";

export interface ArchetypeMilestone {
  key: string;
  title: string;
  objective: string;
  deliverables: string[];
  modules: string[];
  acceptance: string[];
  tests: string[];
  risks: string[];
  skills: string[];
  dependsOn: string[];
}

export interface Decision { decision: string; choice: string; alternatives: string[]; tradeoffs: string; testing: string }

export interface Archetype {
  id: string;
  title: string;
  pitch: string;
  problem: string;
  primaryDomain: string;
  domains: string[];
  runtime: Runtime;
  /** Skills the finished project demonstrates, weighted by how central they are. */
  skills: { id: string; weight: number }[];
  /** Existing skills that make the project faster or deeper. */
  leverages: string[];
  newTechnologies: string[];
  users: string;
  challenges: string[];
  deliverables: string[];
  components: { name: string; responsibility: string }[];
  dataFlow: string;
  externalDeps: string[];
  paidServices: string[];
  hardware: string[];
  risks: string[];
  portfolioValue: string;
  /** 0..1 engineering depth (concurrency, failure handling, performance work). */
  depth: number;
  decisions: Decision[];
  dataModels: string[];
  concurrency: string;
  security: string;
  observability: string;
  errorHandling: string;
  performance: string;
  deployment: string;
  milestones: ArchetypeMilestone[];
  testPlan: { unit: string[]; integration: string[]; e2e: string[]; failure: string[]; performance: string[]; security: string[] };
}

const m = (key: string, title: string, objective: string, x: Omit<ArchetypeMilestone, "key" | "title" | "objective">): ArchetypeMilestone => ({ key, title, objective, ...x });

export const ARCHETYPES: Archetype[] = [
  {
    id: "raft-kv",
    title: "Replicated key-value store with Raft consensus",
    pitch: "A fault-tolerant key-value service that keeps serving reads and writes while nodes crash and network partitions heal.",
    problem: "Single-node stores lose availability on failure; replication without consensus loses or reorders writes.",
    primaryDomain: "Distributed systems", domains: ["Distributed systems", "Networking", "Backend"], runtime: "go",
    skills: [{ id: "go", weight: 1 }, { id: "concurrency", weight: 1 }, { id: "networking", weight: 0.8 }, { id: "backend", weight: 0.7 }, { id: "testing", weight: 0.7 }, { id: "systems", weight: 0.6 }, { id: "tcp", weight: 0.4 }],
    leverages: ["c", "cpp", "python", "freertos"],
    newTechnologies: ["Raft consensus", "Go channels and goroutines", "deterministic network simulation"],
    users: "Services needing a small, strongly consistent configuration or lock store.",
    challenges: ["Leader election under randomized timeouts", "Log replication and commit-index safety", "Partition tolerance and stale-leader fencing", "Deterministic fault-injection tests"],
    deliverables: ["Library + server binary", "Linearizable client API", "Partition/crash simulation harness", "Throughput/latency benchmark", "Design doc on safety invariants"],
    components: [
      { name: "raft", responsibility: "Election, log replication, commit index, persistence hooks" },
      { name: "transport", responsibility: "RPC abstraction with an in-memory simulated network for tests" },
      { name: "kv", responsibility: "State machine applying committed log entries" },
      { name: "server", responsibility: "Client API, request deduplication, leader redirection" },
    ],
    dataFlow: "Client → leader server → raft log append → replicate to followers → commit → apply to kv state machine → respond.",
    externalDeps: ["Go standard library only"], paidServices: [], hardware: [],
    risks: ["Subtle safety bugs: mitigated by invariant checks in every simulated step", "Scope creep (snapshots, membership changes) kept out of v1"],
    portfolioValue: "Shows reasoning about correctness under failure, which is rare in student portfolios and valued for backend and infrastructure roles.",
    depth: 0.95,
    decisions: [
      { decision: "Consensus algorithm", choice: "Raft", alternatives: ["Multi-Paxos", "Primary-backup with heartbeats"], tradeoffs: "Raft is understandable and well specified; primary-backup is simpler but unsafe under partitions.", testing: "Safety invariants (one leader per term, log matching) asserted after every simulated event." },
      { decision: "Transport", choice: "Interface with simulated in-memory network", alternatives: ["gRPC from day one"], tradeoffs: "Simulation makes partitions and message loss deterministic and fast; a real TCP transport is added behind the same interface.", testing: "Seeded random schedules reproduce failures exactly." },
    ],
    dataModels: ["LogEntry{term,index,command}", "PersistentState{currentTerm,votedFor,log}", "KV map[string]string"],
    concurrency: "One goroutine per node event loop; all state mutation on that loop; channels for RPC delivery.",
    security: "No auth in v1 (documented); input size limits on keys/values; no unsafe deserialization.",
    observability: "Structured logs per node and term; counters for elections, commits, and RPC failures.",
    errorHandling: "Timeouts and retries on RPC; idempotent client requests via client ID and sequence number.",
    performance: "Benchmark commit latency and throughput for 3- and 5-node clusters in simulation.",
    deployment: "Single static binary; docker-compose 3-node demo (optional).",
    milestones: [
      m("m1-election", "Leader election", "Implement terms, RequestVote and randomized election timeouts over a simulated network.", { deliverables: ["raft node state machine", "simulated transport"], modules: ["raft", "transport"], acceptance: ["Exactly one leader elected in a healthy 3-node cluster", "A new leader is elected after the leader is partitioned"], tests: ["election under normal conditions", "re-election after leader partition", "no two leaders in the same term (invariant)"], risks: ["Timer flakiness: use a virtual clock"], skills: ["go", "concurrency", "networking"], dependsOn: [] }),
      m("m2-replication", "Log replication and commit", "AppendEntries, log matching, commit index advancement.", { deliverables: ["log replication", "commit tracking"], modules: ["raft"], acceptance: ["Entries replicate to a majority and commit", "Followers with divergent logs are repaired"], tests: ["replicate N entries", "follower catch-up after partition", "log matching invariant"], risks: ["Off-by-one in prevLogIndex"], skills: ["go", "concurrency", "testing"], dependsOn: ["m1-election"] }),
      m("m3-kv", "Key-value state machine and client API", "Apply committed entries to a KV store with linearizable get/put and request deduplication.", { deliverables: ["kv package", "server API", "client"], modules: ["kv", "server"], acceptance: ["Writes are visible after commit", "Duplicate client requests apply once"], tests: ["put/get through leader", "duplicate request idempotency", "redirect from follower"], risks: ["Stale reads from deposed leaders"], skills: ["go", "backend"], dependsOn: ["m2-replication"] }),
      m("m4-faults", "Fault injection, benchmarks and docs", "Randomized partition/crash schedules, benchmark harness and design documentation.", { deliverables: ["fault-injection suite", "benchmark", "README + DESIGN.md", "CI workflow"], modules: ["transport", "server"], acceptance: ["100 seeded random schedules preserve all safety invariants", "Benchmark prints reproducible latency/throughput"], tests: ["seeded chaos test", "benchmark smoke"], risks: ["Long test times: bound schedule length"], skills: ["testing", "ci", "systems"], dependsOn: ["m3-kv"] }),
    ],
    testPlan: { unit: ["vote granting rules", "log matching"], integration: ["3/5-node clusters in simulation"], e2e: ["client put/get across leader change"], failure: ["partitions", "message loss", "crash-restart"], performance: ["commit latency vs cluster size"], security: ["oversized input rejection"] },
  },
  {
    id: "api-gateway",
    title: "Rate-limited HTTP API gateway with circuit breaking and metrics",
    pitch: "A reverse proxy that protects upstream services with token-bucket rate limits, circuit breakers and retries, and exposes Prometheus-style metrics.",
    problem: "Backends fail under bursts and cascading failures; teams need per-client limits and graceful degradation.",
    primaryDomain: "Backend and distributed systems", domains: ["Backend", "Networking", "Reliability"], runtime: "node",
    skills: [{ id: "typescript", weight: 1 }, { id: "node", weight: 0.9 }, { id: "backend", weight: 0.9 }, { id: "rest", weight: 0.7 }, { id: "networking", weight: 0.7 }, { id: "testing", weight: 0.8 }, { id: "security", weight: 0.5 }, { id: "ci", weight: 0.4 }],
    leverages: ["javascript", "express", "rest"],
    newTechnologies: ["Token-bucket rate limiting", "circuit breaker state machine", "Prometheus exposition format"],
    users: "Teams fronting internal HTTP services that need protection and visibility.",
    challenges: ["Accurate rate limiting under concurrency", "Half-open circuit probing", "Streaming proxying without buffering whole bodies", "Graceful shutdown with in-flight requests"],
    deliverables: ["Gateway server", "YAML/JSON route config", "Metrics endpoint", "Load-test script", "Architecture doc"],
    components: [
      { name: "config", responsibility: "Validated route and limit configuration (zod)" },
      { name: "limiter", responsibility: "Token buckets per client and route" },
      { name: "breaker", responsibility: "Closed/open/half-open state per upstream" },
      { name: "proxy", responsibility: "Streaming forwarder with timeouts and retries" },
      { name: "metrics", responsibility: "Counters and latency histograms in text exposition format" },
    ],
    dataFlow: "Request → route match → rate limit → circuit check → proxied upstream call (timeout, retry on idempotent methods) → metrics → response.",
    externalDeps: ["Node.js 22 standard library", "zod"], paidServices: [], hardware: [],
    risks: ["Clock-based tests flaking: inject a clock", "HTTP edge cases: keep v1 to HTTP/1.1"],
    portfolioValue: "Demonstrates reliability engineering patterns used by production platform teams, with measurable behaviour.",
    depth: 0.85,
    decisions: [
      { decision: "Rate-limit algorithm", choice: "Token bucket", alternatives: ["Fixed window", "Sliding log"], tradeoffs: "Allows bursts with bounded average rate and O(1) memory per key; sliding log is precise but memory-heavy.", testing: "Fake clock drives exact refill assertions." },
      { decision: "HTTP stack", choice: "node:http without a framework", alternatives: ["Express", "Fastify"], tradeoffs: "Full control over streaming and timeouts; frameworks add little for a proxy.", testing: "Integration tests spin up real upstream servers on ephemeral ports." },
    ],
    dataModels: ["Route{path,upstream,limits,retry}", "Bucket{tokens,updatedAt}", "Breaker{state,failures,openedAt}"],
    concurrency: "Event-loop concurrency; per-key state updated synchronously to avoid races; bounded upstream sockets.",
    security: "Header sanitisation (hop-by-hop removal), request size limits, no open-proxy behaviour (only configured upstreams).",
    observability: "Request/latency/limit/breaker metrics; structured JSON logs with request IDs.",
    errorHandling: "Upstream timeouts → 504; open circuit → 503 with Retry-After; limit → 429.",
    performance: "Measure added latency (p50/p99) versus direct upstream at fixed concurrency.",
    deployment: "Docker image and example config; runs locally.",
    milestones: [
      m("m1-proxy", "Config-driven streaming proxy", "Validated configuration and a streaming reverse proxy with timeouts.", { deliverables: ["config loader", "proxy server"], modules: ["config", "proxy"], acceptance: ["Routes forward to configured upstreams", "Unknown routes return 404; invalid config fails fast"], tests: ["route matching", "streaming body pass-through", "upstream timeout → 504"], risks: ["Header handling"], skills: ["typescript", "node", "backend", "networking"], dependsOn: [] }),
      m("m2-limits", "Token-bucket rate limiting", "Per-client and per-route limits with Retry-After.", { deliverables: ["limiter", "429 handling"], modules: ["limiter"], acceptance: ["Bursts above capacity get 429", "Tokens refill at the configured rate"], tests: ["fake-clock refill", "independent keys", "concurrent requests"], risks: ["Key cardinality: cap and evict"], skills: ["typescript", "concurrency", "testing"], dependsOn: ["m1-proxy"] }),
      m("m3-breaker", "Circuit breaker and retries", "Breaker state machine and retry policy for idempotent methods.", { deliverables: ["breaker", "retry policy"], modules: ["breaker", "proxy"], acceptance: ["Repeated upstream failures open the circuit", "Half-open probe closes it on success", "POST is never retried"], tests: ["state transitions", "retry only on idempotent methods"], risks: ["Thundering herd on half-open"], skills: ["backend", "testing"], dependsOn: ["m1-proxy"] }),
      m("m4-metrics", "Metrics, load test and docs", "Metrics endpoint, load-test script, README, architecture doc and CI.", { deliverables: ["/metrics", "load test", "README", "CI workflow"], modules: ["metrics"], acceptance: ["Metrics reflect requests, limits and breaker state", "Load test reports latency percentiles"], tests: ["metrics exposition format", "end-to-end scenario test"], risks: ["Benchmark noise: document environment"], skills: ["ci", "testing", "rest"], dependsOn: ["m2-limits", "m3-breaker"] }),
    ],
    testPlan: { unit: ["bucket math", "breaker transitions", "config validation"], integration: ["proxy against real local upstreams"], e2e: ["scenario: burst → 429, failures → 503, recovery"], failure: ["upstream timeout", "upstream reset", "slow client"], performance: ["added latency p50/p99"], security: ["hop-by-hop header stripping", "body size limit"] },
  },
  {
    id: "wal-tsdb",
    title: "Crash-safe time-series storage engine with a write-ahead log",
    pitch: "An embedded time-series database that survives power loss mid-write, compresses data, and answers range queries quickly.",
    problem: "Sensor and telemetry data needs durable, compact storage with fast windowed queries, without a full database server.",
    primaryDomain: "Systems and storage", domains: ["Systems", "Databases", "Performance"], runtime: "rust",
    skills: [{ id: "rust", weight: 1 }, { id: "systems", weight: 1 }, { id: "concurrency", weight: 0.6 }, { id: "testing", weight: 0.8 }, { id: "relational-design", weight: 0.3 }],
    leverages: ["c", "cpp", "sensor-calibration", "kalman"],
    newTechnologies: ["Rust ownership and error handling", "write-ahead logging", "Gorilla-style delta-of-delta compression"],
    users: "Telemetry collectors on edge devices and test benches.",
    challenges: ["Atomic, checksummed WAL records", "Crash recovery with torn-write detection", "Bit-level compression", "Block index for range queries"],
    deliverables: ["Library crate + CLI", "Crash-recovery test harness", "Compression and query benchmarks", "Format specification"],
    components: [
      { name: "wal", responsibility: "Append-only, CRC-checked log with fsync policy" },
      { name: "codec", responsibility: "Timestamp and value compression" },
      { name: "segments", responsibility: "Immutable compressed blocks plus index" },
      { name: "query", responsibility: "Range scans and downsampling aggregates" },
    ],
    dataFlow: "Write → WAL append (CRC) → memtable → flush to compressed segment → index; recovery replays WAL after the last flushed segment.",
    externalDeps: ["crc32fast (MIT/Apache)"], paidServices: [], hardware: [],
    risks: ["fsync semantics differ by OS: documented and tested via simulated torn writes"],
    portfolioValue: "Storage-engine internals (durability, recovery, compression) demonstrate low-level engineering beyond application code.",
    depth: 0.9,
    decisions: [
      { decision: "Durability", choice: "WAL with CRC32 per record", alternatives: ["Write-in-place with journaling", "mmap"], tradeoffs: "WAL makes recovery simple and detectable; mmap complicates crash semantics.", testing: "Tests truncate and corrupt WAL bytes at every offset and assert recovery." },
      { decision: "Compression", choice: "Delta-of-delta timestamps + XOR floats", alternatives: ["zstd blocks"], tradeoffs: "Domain-specific codec is far smaller for regular series and shows bit-level work.", testing: "Property tests: decode(encode(x)) == x." },
    ],
    dataModels: ["Record{series,ts,value}", "Segment{min_ts,max_ts,offset,len}", "WAL entry{len,crc,payload}"],
    concurrency: "Single writer, many readers via immutable segments (Arc) and an RwLock on the memtable.",
    security: "Bounds-checked parsing of on-disk data; corrupted input never panics.",
    observability: "Counters for flushes, recovered records and corruption events.",
    errorHandling: "Typed errors; corrupted tails are truncated with a logged warning.",
    performance: "Benchmark ingest rate, bytes/point, and range-query latency against an uncompressed baseline.",
    deployment: "Crate with CLI; no service required.",
    milestones: [
      m("m1-wal", "Write-ahead log", "Append and replay CRC-checked records with torn-write detection.", { deliverables: ["wal module"], modules: ["wal"], acceptance: ["Replayed records equal written records", "Truncation at any byte offset recovers every complete record"], tests: ["round trip", "truncate at every offset", "corrupt byte detection"], risks: ["Partial header reads"], skills: ["rust", "systems", "testing"], dependsOn: [] }),
      m("m2-codec", "Compression codec", "Delta-of-delta timestamp and XOR value compression.", { deliverables: ["codec module"], modules: ["codec"], acceptance: ["Lossless round trip", "≥3x smaller than raw for regular series"], tests: ["property round trip", "compression ratio check"], risks: ["Bit-packing errors"], skills: ["rust", "systems"], dependsOn: [] }),
      m("m3-segments", "Segments, index and queries", "Flush memtable to compressed segments and answer range queries.", { deliverables: ["segments", "query"], modules: ["segments", "query"], acceptance: ["Range queries return exactly the stored points", "Recovery after flush + WAL replay is complete"], tests: ["range query correctness", "recovery across flush"], risks: ["Off-by-one at block boundaries"], skills: ["rust", "concurrency"], dependsOn: ["m1-wal", "m2-codec"] }),
      m("m4-bench", "CLI, benchmarks and format spec", "CLI, reproducible benchmarks, format specification, CI.", { deliverables: ["CLI", "benchmarks", "FORMAT.md", "CI"], modules: ["query"], acceptance: ["Benchmark reports ingest rate and bytes/point"], tests: ["CLI smoke"], risks: ["Benchmark variance"], skills: ["testing", "ci"], dependsOn: ["m3-segments"] }),
    ],
    testPlan: { unit: ["codec", "crc", "index lookup"], integration: ["write → flush → crash → recover"], e2e: ["CLI ingest and query"], failure: ["torn writes", "bit flips", "disk-full simulation"], performance: ["ingest/s", "bytes/point", "query latency"], security: ["malformed file fuzz cases never panic"] },
  },
  {
    id: "cdc-pipeline",
    title: "Idempotent event ingestion pipeline with exactly-once effects on PostgreSQL",
    pitch: "A data pipeline that ingests messy event batches, deduplicates and validates them, and loads analytics tables exactly once, even after crashes mid-batch.",
    problem: "ETL jobs that rerun after failures double-count data; analysts need trustworthy, reproducible tables.",
    primaryDomain: "Data engineering", domains: ["Data engineering", "Databases", "Reliability"], runtime: "python",
    skills: [{ id: "data-engineering", weight: 1 }, { id: "python", weight: 0.8 }, { id: "postgresql", weight: 0.9 }, { id: "sql", weight: 0.9 }, { id: "testing", weight: 0.7 }, { id: "airflow", weight: 0.3 }, { id: "docker", weight: 0.4 }],
    leverages: ["pandas", "sql", "statistics", "data-analysis"],
    newTechnologies: ["Idempotent upserts and watermarks", "schema validation (pydantic)", "SQLite-backed test harness with a PostgreSQL dialect"],
    users: "Analytics teams loading third-party or device event feeds.",
    challenges: ["Exactly-once effects via batch ledger and idempotency keys", "Late and out-of-order events with watermarks", "Schema drift handling with quarantine", "Crash between load and commit"],
    deliverables: ["Pipeline package and CLI", "Quarantine reports", "Data-quality checks", "Recovery tests", "Lineage doc"],
    components: [
      { name: "ingest", responsibility: "Read JSONL/CSV batches with checksums" },
      { name: "validate", responsibility: "Schema validation; bad rows to quarantine with reasons" },
      { name: "transform", responsibility: "Dedup by event ID, watermarking, sessionisation" },
      { name: "load", responsibility: "Transactional upserts plus batch ledger" },
    ],
    dataFlow: "Batch file → checksum ledger check → validate → transform → single transaction (upserts + ledger row) → quality checks.",
    externalDeps: ["pydantic", "pytest"], paidServices: [], hardware: [],
    risks: ["Needing a real PostgreSQL in the sandbox: tests use SQLite with the same SQL subset; PostgreSQL integration is optional in CI"],
    portfolioValue: "Shows data correctness thinking (idempotency, lineage, quality gates) that data-engineering roles screen for.",
    depth: 0.8,
    decisions: [
      { decision: "Exactly-once", choice: "Batch ledger + idempotent upserts in one transaction", alternatives: ["Delete-and-reload", "Kafka transactions"], tradeoffs: "Works on any SQL database and survives reruns; streaming infrastructure is out of scope locally.", testing: "Kill-point tests crash before and after commit and rerun." },
    ],
    dataModels: ["events(event_id PK, ts, user_id, type, payload)", "batch_ledger(batch_sha PK, rows, loaded_at)", "quarantine(batch_sha, line, reason)"],
    concurrency: "One loader at a time per table, enforced by an advisory lock or ledger uniqueness.",
    security: "Parameterised SQL only; paths confined to the input directory.",
    observability: "Per-batch metrics: rows read/valid/quarantined/loaded, duration.",
    errorHandling: "Bad rows quarantined, not fatal; infrastructure errors abort the batch transaction.",
    performance: "Rows/second for 100k-row batches, before and after vectorised transforms.",
    deployment: "CLI with a sample dataset; optional docker-compose PostgreSQL.",
    milestones: [
      m("m1-ingest", "Ingest and validation", "Read batches, checksum them, validate rows and quarantine failures.", { deliverables: ["ingest", "validate"], modules: ["ingest", "validate"], acceptance: ["Valid rows parsed; invalid rows quarantined with reasons"], tests: ["schema validation", "quarantine reasons", "checksum stability"], risks: ["Encoding issues"], skills: ["python", "data-engineering"], dependsOn: [] }),
      m("m2-transform", "Dedup, watermarks and sessions", "Deduplicate by event ID, drop events behind the watermark, build sessions.", { deliverables: ["transform"], modules: ["transform"], acceptance: ["Duplicates removed; late events counted", "Sessions split on 30-minute gaps"], tests: ["dedup", "watermark", "sessionisation"], risks: ["Timezone handling"], skills: ["python", "data-engineering", "testing"], dependsOn: ["m1-ingest"] }),
      m("m3-load", "Transactional exactly-once load", "Upserts and ledger in one transaction; reruns are no-ops.", { deliverables: ["load", "ledger"], modules: ["load"], acceptance: ["Rerunning a batch changes nothing", "A crash before commit leaves no partial rows"], tests: ["rerun idempotency", "kill-point before/after commit"], risks: ["SQL dialect differences"], skills: ["sql", "postgresql", "data-engineering"], dependsOn: ["m2-transform"] }),
      m("m4-quality", "Quality checks, CLI and docs", "Data-quality assertions, CLI, lineage documentation and CI.", { deliverables: ["quality checks", "CLI", "README", "CI"], modules: ["load"], acceptance: ["Quality report flags null spikes and duplicates"], tests: ["quality check cases", "CLI end-to-end"], risks: [], skills: ["testing", "ci"], dependsOn: ["m3-load"] }),
    ],
    testPlan: { unit: ["validators", "dedup", "watermark"], integration: ["end-to-end batch load on SQLite"], e2e: ["CLI over sample data"], failure: ["crash before commit", "corrupt file", "duplicate batch"], performance: ["rows/s on 100k batch"], security: ["SQL parameterisation", "path confinement"] },
  },
  {
    id: "crdt-editor",
    title: "Real-time collaborative editor with CRDT synchronisation",
    pitch: "A browser text editor where several users edit concurrently, offline edits merge without conflicts, and the server can restart without losing state.",
    problem: "Naive last-write-wins collaboration loses edits; locking blocks users.",
    primaryDomain: "Frontend and real-time systems", domains: ["Frontend", "Distributed systems", "Networking"], runtime: "node",
    skills: [{ id: "typescript", weight: 1 }, { id: "react", weight: 0.8 }, { id: "frontend", weight: 0.9 }, { id: "concurrency", weight: 0.7 }, { id: "networking", weight: 0.6 }, { id: "testing", weight: 0.7 }, { id: "node", weight: 0.5 }],
    leverages: ["react", "next", "javascript", "tailwind"],
    newTechnologies: ["Sequence CRDT (RGA)", "WebSocket sync protocol", "property-based convergence tests"],
    users: "Small teams editing shared notes.",
    challenges: ["Convergence under concurrent inserts/deletes", "Causal delivery and reconnection", "Efficient encoding of operations", "Persistence and snapshotting on the server"],
    deliverables: ["CRDT library", "WebSocket sync server", "React editor UI", "Convergence property tests", "Protocol doc"],
    components: [
      { name: "crdt", responsibility: "RGA sequence with unique IDs and tombstones" },
      { name: "protocol", responsibility: "Versioned operation messages and vector clocks" },
      { name: "server", responsibility: "Relay, persistence log and snapshots" },
      { name: "editor", responsibility: "React UI mapping text edits to CRDT operations" },
    ],
    dataFlow: "Local edit → CRDT op → apply locally → send → server log → broadcast → remote apply; reconnect replays missing ops by vector clock.",
    externalDeps: ["ws", "react", "fast-check (tests)"], paidServices: [], hardware: [],
    risks: ["UI complexity: keep a plain textarea-based editor"],
    portfolioValue: "Combines algorithms, networking and frontend in a way recruiters can try live.",
    depth: 0.85,
    decisions: [
      { decision: "Merge strategy", choice: "Operation-based RGA CRDT", alternatives: ["Operational transformation", "Server-locked editing"], tradeoffs: "CRDTs converge without a central transform server and support offline edits.", testing: "Property tests: random concurrent histories converge on all replicas." },
    ],
    dataModels: ["Op{id:(site,counter),after,char|delete}", "Doc{ops,tombstones}", "VectorClock"],
    concurrency: "Concurrent replicas; server is a relay plus durable log, not a lock.",
    security: "Message validation and size limits; per-document access token (local).",
    observability: "Connected clients, ops/s, replay sizes.",
    errorHandling: "Reconnect with exponential backoff; duplicate ops ignored by ID.",
    performance: "Ops/s and memory per 10k-character document.",
    deployment: "Node server + static UI; docker-compose demo.",
    milestones: [
      m("m1-crdt", "Sequence CRDT core", "Implement RGA insert/delete with convergence guarantees.", { deliverables: ["crdt library"], modules: ["crdt"], acceptance: ["Random concurrent histories converge on all replicas"], tests: ["property-based convergence", "idempotent re-delivery"], risks: ["Tie-breaking bugs"], skills: ["typescript", "concurrency", "testing"], dependsOn: [] }),
      m("m2-sync", "Sync protocol and server", "WebSocket relay with persistence and catch-up by vector clock.", { deliverables: ["protocol", "server"], modules: ["protocol", "server"], acceptance: ["A reconnecting client receives exactly the missing ops", "Server restart keeps documents"], tests: ["catch-up", "restart persistence", "malformed message rejected"], risks: ["Ordering on reconnect"], skills: ["node", "networking"], dependsOn: ["m1-crdt"] }),
      m("m3-ui", "React editor", "Editor that maps text changes to CRDT ops and renders remote changes.", { deliverables: ["editor UI"], modules: ["editor"], acceptance: ["Two clients' concurrent edits converge in the UI"], tests: ["diff-to-ops mapping", "component tests"], risks: ["Cursor stability"], skills: ["react", "frontend", "typescript"], dependsOn: ["m2-sync"] }),
      m("m4-docs", "Benchmarks, docs and CI", "Protocol documentation, benchmarks and CI.", { deliverables: ["PROTOCOL.md", "benchmarks", "CI"], modules: ["crdt"], acceptance: ["Benchmark reports ops/s"], tests: ["benchmark smoke"], risks: [], skills: ["ci", "testing"], dependsOn: ["m3-ui"] }),
    ],
    testPlan: { unit: ["CRDT operations"], integration: ["server catch-up"], e2e: ["two-client convergence"], failure: ["disconnect mid-edit", "duplicate delivery", "server restart"], performance: ["ops/s", "memory per doc"], security: ["message size and schema validation"] },
  },
  {
    id: "packet-analyzer",
    title: "Network protocol analyzer with TCP stream reassembly",
    pitch: "A pcap analysis tool that parses Ethernet/IP/TCP/UDP, reassembles TCP streams, decodes HTTP and DNS, and flags anomalies.",
    problem: "Debugging network issues needs protocol-level visibility; GUI tools are heavy and not scriptable.",
    primaryDomain: "Networking", domains: ["Networking", "Systems", "Security"], runtime: "python",
    skills: [{ id: "networking", weight: 1 }, { id: "tcp", weight: 1 }, { id: "python", weight: 0.7 }, { id: "security", weight: 0.5 }, { id: "linux", weight: 0.4 }, { id: "testing", weight: 0.7 }],
    leverages: ["python", "c", "spi"],
    newTechnologies: ["pcap file format", "TCP sequence-number reassembly", "DNS wire format"],
    users: "Developers and students diagnosing network behaviour offline.",
    challenges: ["Out-of-order and retransmitted segment reassembly", "Sequence wraparound", "Defensive parsing of malformed packets", "Streaming large captures in bounded memory"],
    deliverables: ["Parser library + CLI", "Stream reassembly", "HTTP/DNS decoders", "Anomaly report", "Fixture captures"],
    components: [
      { name: "pcap", responsibility: "Streaming pcap reader" },
      { name: "layers", responsibility: "Ethernet/IPv4/IPv6/TCP/UDP parsers" },
      { name: "reassembly", responsibility: "Per-flow TCP stream reconstruction" },
      { name: "decoders", responsibility: "HTTP/1.1 and DNS" },
      { name: "report", responsibility: "Flow summaries and anomalies (retransmits, resets, port scans)" },
    ],
    dataFlow: "pcap → packets → layer parsers → flow table → reassembled streams → decoders → report.",
    externalDeps: ["Python standard library", "pytest"], paidServices: [], hardware: [],
    risks: ["Capture fixtures: generated synthetically in tests (no private traffic)"],
    portfolioValue: "Demonstrates protocol fluency and careful binary parsing, which is directly relevant to networking and security roles.",
    depth: 0.8,
    decisions: [
      { decision: "Parsing approach", choice: "Hand-written struct-based parsers", alternatives: ["scapy"], tradeoffs: "Shows protocol understanding and keeps dependencies minimal; scapy hides the interesting parts.", testing: "Synthetic packets built in tests cover edge cases exactly." },
    ],
    dataModels: ["Packet", "FlowKey(5-tuple)", "Stream{segments,next_seq}", "DnsMessage"],
    concurrency: "Single-pass streaming; bounded per-flow buffers.",
    security: "All length fields bounds-checked; malformed input never raises uncaught exceptions.",
    observability: "Counters of parsed/malformed packets per layer.",
    errorHandling: "Malformed packets are counted and skipped.",
    performance: "Packets/second on a 100k-packet synthetic capture; peak memory.",
    deployment: "CLI package.",
    milestones: [
      m("m1-layers", "pcap reader and layer parsers", "Stream pcap files and parse L2–L4 headers defensively.", { deliverables: ["pcap", "layers"], modules: ["pcap", "layers"], acceptance: ["Synthetic captures parse into correct headers", "Malformed packets are counted, not fatal"], tests: ["header field parsing", "truncated packet handling"], risks: ["Endianness"], skills: ["python", "networking"], dependsOn: [] }),
      m("m2-reassembly", "TCP stream reassembly", "Rebuild byte streams from out-of-order and retransmitted segments.", { deliverables: ["reassembly"], modules: ["reassembly"], acceptance: ["Out-of-order and duplicate segments yield the exact original stream"], tests: ["reorder", "retransmit", "sequence wraparound"], risks: ["Overlapping segments"], skills: ["tcp", "networking", "testing"], dependsOn: ["m1-layers"] }),
      m("m3-decoders", "HTTP and DNS decoders", "Decode HTTP/1.1 requests/responses and DNS queries/answers.", { deliverables: ["decoders"], modules: ["decoders"], acceptance: ["HTTP messages split correctly with Content-Length/chunked", "DNS names with compression pointers decode; loops rejected"], tests: ["chunked encoding", "DNS compression loop"], risks: ["Pointer loops"], skills: ["networking", "security"], dependsOn: ["m2-reassembly"] }),
      m("m4-report", "Anomaly report, CLI and docs", "Flow summaries, anomaly detection, CLI, README, CI.", { deliverables: ["report", "CLI", "README", "CI"], modules: ["report"], acceptance: ["Report flags SYN scans and reset storms in fixtures"], tests: ["anomaly fixtures", "CLI end-to-end"], risks: [], skills: ["testing", "ci"], dependsOn: ["m3-decoders"] }),
    ],
    testPlan: { unit: ["each layer parser"], integration: ["capture → report"], e2e: ["CLI on fixtures"], failure: ["truncated capture", "malformed lengths"], performance: ["packets/s", "peak memory"], security: ["fuzz-style malformed inputs"] },
  },
  {
    id: "k8s-operator",
    title: "Self-healing job scheduler with a Kubernetes-style reconciliation loop",
    pitch: "A controller that reconciles desired job specs against observed state, restarts failed work with backoff, and survives its own crashes.",
    problem: "Batch jobs fail and drift; imperative scripts cannot converge to a desired state reliably.",
    primaryDomain: "Cloud and infrastructure", domains: ["Cloud", "Distributed systems", "DevOps"], runtime: "go",
    skills: [{ id: "kubernetes", weight: 0.9 }, { id: "go", weight: 1 }, { id: "docker", weight: 0.6 }, { id: "concurrency", weight: 0.7 }, { id: "ci", weight: 0.5 }, { id: "testing", weight: 0.7 }, { id: "backend", weight: 0.5 }],
    leverages: ["docker", "automation", "power-automate"],
    newTechnologies: ["Level-triggered reconciliation", "work queues with rate-limited requeue", "Kubernetes API object model (fake client)"],
    users: "Platform teams running recurring batch workloads.",
    challenges: ["Idempotent level-triggered reconcile", "Exponential backoff requeue", "Leader election for HA controllers", "Testing against a fake API server"],
    deliverables: ["Controller binary", "CRD-like spec schema", "Fake API server for tests", "Chaos test", "Operations runbook"],
    components: [
      { name: "api", responsibility: "Object store with resource versions and watch (in-memory fake; Kubernetes adapter later)" },
      { name: "queue", responsibility: "Deduplicating, rate-limited work queue" },
      { name: "reconciler", responsibility: "Desired vs observed diff and actions" },
      { name: "runner", responsibility: "Executes jobs (local processes in a sandboxed demo)" },
    ],
    dataFlow: "Watch events → enqueue key → reconcile(get spec, get status, act) → update status with optimistic concurrency → requeue on error.",
    externalDeps: ["Go standard library"], paidServices: [], hardware: [],
    risks: ["Needing a real cluster: core logic runs against a fake API; a kind-based demo is optional and documented"],
    portfolioValue: "Shows understanding of how Kubernetes controllers actually work, beyond writing YAML.",
    depth: 0.85,
    decisions: [
      { decision: "Control model", choice: "Level-triggered reconciliation", alternatives: ["Edge-triggered event handlers"], tradeoffs: "Converges after missed events or crashes; edge-triggered logic drifts.", testing: "Drop random watch events and assert convergence." },
    ],
    dataModels: ["JobSpec{image,schedule,retries}", "JobStatus{phase,attempts,lastError}", "ResourceVersion"],
    concurrency: "N reconcile workers; per-key serialisation guaranteed by the queue.",
    security: "No shell interpolation of spec fields; resource limits on runner processes.",
    observability: "Reconcile duration, queue depth, requeues.",
    errorHandling: "Conflicts retried with fresh reads; terminal failures recorded in status.",
    performance: "Reconciles/second and convergence time for 1k objects.",
    deployment: "Binary; optional kind demo manifests.",
    milestones: [
      m("m1-api", "Fake API with watches", "Versioned object store with optimistic concurrency and watch streams.", { deliverables: ["api"], modules: ["api"], acceptance: ["Stale resourceVersion updates are rejected", "Watchers receive ordered events"], tests: ["optimistic concurrency", "watch ordering"], risks: [], skills: ["go", "concurrency"], dependsOn: [] }),
      m("m2-queue", "Rate-limited work queue", "Deduplicating queue with exponential backoff.", { deliverables: ["queue"], modules: ["queue"], acceptance: ["A key is never processed concurrently", "Backoff grows exponentially and resets on success"], tests: ["dedup", "per-key serialisation", "backoff timing (fake clock)"], risks: [], skills: ["go", "concurrency", "testing"], dependsOn: [] }),
      m("m3-reconcile", "Reconciler and runner", "Converge desired job specs to observed status with restarts.", { deliverables: ["reconciler", "runner"], modules: ["reconciler", "runner"], acceptance: ["Failed jobs restart up to the retry limit", "Deleting a spec stops its job"], tests: ["convergence", "retry limit", "deletion"], risks: ["Orphaned processes"], skills: ["kubernetes", "backend"], dependsOn: ["m1-api", "m2-queue"] }),
      m("m4-chaos", "Chaos tests, docs and CI", "Controller crash/restart and dropped-event chaos tests; runbook and CI.", { deliverables: ["chaos tests", "RUNBOOK.md", "CI"], modules: ["reconciler"], acceptance: ["System converges after random controller restarts and dropped events"], tests: ["seeded chaos convergence"], risks: [], skills: ["ci", "testing", "docker"], dependsOn: ["m3-reconcile"] }),
    ],
    testPlan: { unit: ["queue", "diff logic"], integration: ["controller against fake API"], e2e: ["spec → running → failed → restarted"], failure: ["controller crash", "dropped watch events", "conflicts"], performance: ["convergence time for 1k objects"], security: ["no shell injection via spec"] },
  },
  {
    id: "supply-chain-scanner",
    title: "Dependency and secret scanner for CI pipelines",
    pitch: "A CLI that inventories dependencies across npm and pip lockfiles, matches them against an offline advisory database, detects committed secrets, and emits SARIF for code review.",
    problem: "Teams ship vulnerable dependencies and leaked keys because checks are slow, noisy or missing from CI.",
    primaryDomain: "Security", domains: ["Security", "Developer tooling", "DevOps"], runtime: "node",
    skills: [{ id: "security", weight: 1 }, { id: "security-automation", weight: 1 }, { id: "typescript", weight: 0.8 }, { id: "ci", weight: 0.8 }, { id: "testing", weight: 0.7 }, { id: "node", weight: 0.5 }],
    leverages: ["javascript", "python", "automation"],
    newTechnologies: ["Semantic-version range matching", "SARIF output", "entropy-based secret detection"],
    users: "Developers adding a fast, offline security gate to CI.",
    challenges: ["Correct semver range intersection", "Low false-positive secret detection (entropy + context)", "Lockfile parsing across ecosystems", "Deterministic, reviewable output"],
    deliverables: ["CLI", "Advisory DB format + sample", "SARIF/JSON reporters", "GitHub Actions workflow", "Precision/recall evaluation on fixtures"],
    components: [
      { name: "inventory", responsibility: "Parse package-lock.json and requirements/lock files" },
      { name: "advisories", responsibility: "Load offline advisories and match semver ranges" },
      { name: "secrets", responsibility: "Pattern + entropy secret detection with allowlists" },
      { name: "report", responsibility: "SARIF and human-readable output, exit codes" },
    ],
    dataFlow: "Repository → inventory + file walk → advisory match + secret scan → findings → SARIF/JSON → exit code policy.",
    externalDeps: ["semver (MIT)"], paidServices: [], hardware: [],
    risks: ["Advisory data licensing: ship a small synthetic sample; document how to import OSV data"],
    portfolioValue: "Practical security tooling with measurable precision, relevant to security and DevOps internships.",
    depth: 0.75,
    decisions: [
      { decision: "Advisory source", choice: "Offline OSV-format JSON", alternatives: ["Live API calls"], tradeoffs: "Deterministic and CI-friendly; freshness depends on importing the database.", testing: "Fixture advisories with known affected ranges." },
    ],
    dataModels: ["Package{ecosystem,name,version}", "Advisory{id,ranges,severity}", "Finding{rule,location,severity}"],
    concurrency: "Parallel file walking with a bounded pool.",
    security: "Never prints full secret values (masked); symlinks not followed outside the repository.",
    observability: "Timing per phase; finding counts by rule.",
    errorHandling: "Unparseable lockfiles reported as findings, not crashes.",
    performance: "Files/second on a 10k-file synthetic repository.",
    deployment: "npm package + reusable GitHub Action.",
    milestones: [
      m("m1-inventory", "Lockfile inventory", "Parse npm and pip lockfiles into a normalised inventory.", { deliverables: ["inventory"], modules: ["inventory"], acceptance: ["Fixture lockfiles produce exact package lists"], tests: ["npm v3 lockfile", "requirements pins", "malformed file finding"], risks: [], skills: ["typescript", "node"], dependsOn: [] }),
      m("m2-advisories", "Advisory matching", "Match packages against OSV-style affected ranges.", { deliverables: ["advisories"], modules: ["advisories"], acceptance: ["Versions inside ranges are flagged; outside are not"], tests: ["range edges", "multiple ranges"], risks: ["Pre-release semantics"], skills: ["security", "testing"], dependsOn: ["m1-inventory"] }),
      m("m3-secrets", "Secret detection", "Pattern + entropy detection with masking and allowlists.", { deliverables: ["secrets"], modules: ["secrets"], acceptance: ["Fixture secrets found; placeholders and hashes not flagged; values masked in output"], tests: ["true/false positive fixtures", "masking"], risks: ["False positives"], skills: ["security-automation", "security"], dependsOn: [] }),
      m("m4-report", "SARIF, CI workflow and evaluation", "SARIF output, exit-code policy, GitHub Actions workflow and precision/recall evaluation.", { deliverables: ["report", "workflow", "EVALUATION.md"], modules: ["report"], acceptance: ["SARIF validates against the schema subset", "Exit code non-zero above severity threshold"], tests: ["SARIF structure", "exit code policy"], risks: [], skills: ["ci", "security-automation"], dependsOn: ["m2-advisories", "m3-secrets"] }),
    ],
    testPlan: { unit: ["semver matching", "entropy"], integration: ["scan fixture repository"], e2e: ["CLI exit codes"], failure: ["malformed lockfiles", "binary files"], performance: ["files/s"], security: ["masking", "no symlink escape"] },
  },
  {
    id: "model-serving",
    title: "ML inference service with dynamic batching and drift monitoring",
    pitch: "A model-serving API that batches concurrent requests for throughput, versions models safely, and detects input drift against the training distribution.",
    problem: "Notebook models rarely survive production: no batching, no versioning, and silent accuracy decay.",
    primaryDomain: "Machine learning systems", domains: ["Machine learning", "Backend", "Reliability"], runtime: "python",
    skills: [{ id: "ml", weight: 0.9 }, { id: "fastapi", weight: 0.8 }, { id: "python", weight: 0.7 }, { id: "backend", weight: 0.7 }, { id: "concurrency", weight: 0.6 }, { id: "testing", weight: 0.7 }, { id: "docker", weight: 0.4 }],
    leverages: ["scikit-learn", "statistics", "pandas", "numpy"],
    newTechnologies: ["Dynamic request batching (asyncio)", "Population stability index for drift", "model registry with atomic promotion"],
    users: "Teams deploying small classical or tabular models.",
    challenges: ["Batching window vs latency tradeoff", "Atomic model swaps without dropping requests", "Statistical drift detection", "Load testing and back-pressure"],
    deliverables: ["FastAPI service", "Model registry", "Drift monitor", "Load test", "Model card"],
    components: [
      { name: "registry", responsibility: "Versioned model artifacts with checksums and atomic promotion" },
      { name: "batcher", responsibility: "Collects requests into batches by size/time" },
      { name: "api", responsibility: "Prediction and health endpoints with validation" },
      { name: "drift", responsibility: "PSI/KS statistics against a reference sample" },
    ],
    dataFlow: "Request → validation → batcher queue → model.predict(batch) → split responses; samples → drift monitor → alerts.",
    externalDeps: ["fastapi", "scikit-learn", "numpy", "pytest", "httpx"], paidServices: [], hardware: [],
    risks: ["Dependency weight in the sandbox: pinned versions and a small model"],
    portfolioValue: "Bridges ML and backend engineering: shows production thinking for ML-adjacent roles.",
    depth: 0.75,
    decisions: [
      { decision: "Batching", choice: "Size-or-timeout dynamic batching", alternatives: ["Per-request inference"], tradeoffs: "Higher throughput at bounded extra latency (max wait).", testing: "Concurrency tests assert batch sizes and latency bounds." },
    ],
    dataModels: ["ModelVersion{id,sha,metrics,promoted_at}", "DriftReport{feature,psi,threshold}"],
    concurrency: "asyncio queue feeding a single inference loop; promotion via reference swap.",
    security: "Input schema validation; artifacts verified by checksum before load (no untrusted pickle).",
    observability: "Batch size histogram, latency percentiles, drift scores.",
    errorHandling: "Back-pressure (429) when the queue is full; failed promotion keeps the old model.",
    performance: "Throughput and p99 latency at concurrency 1/8/32, batched vs unbatched.",
    deployment: "Docker image; local run.",
    milestones: [
      m("m1-registry", "Model training and registry", "Train a small model on a public dataset bundled as a fixture; versioned registry.", { deliverables: ["training script", "registry"], modules: ["registry"], acceptance: ["Artifacts checksum-verified; promotion is atomic"], tests: ["register/promote/rollback", "checksum mismatch rejected"], risks: [], skills: ["ml", "python"], dependsOn: [] }),
      m("m2-batching", "Dynamic batcher and API", "FastAPI service with batched inference.", { deliverables: ["batcher", "api"], modules: ["batcher", "api"], acceptance: ["Concurrent requests are batched; results map back correctly"], tests: ["batch formation", "result routing", "validation errors"], risks: ["Event loop blocking"], skills: ["fastapi", "concurrency", "backend"], dependsOn: ["m1-registry"] }),
      m("m3-drift", "Drift monitoring", "PSI-based drift detection with thresholds.", { deliverables: ["drift"], modules: ["drift"], acceptance: ["Shifted synthetic inputs trigger drift; reference inputs do not"], tests: ["PSI computation", "threshold behaviour"], risks: [], skills: ["ml", "testing"], dependsOn: ["m2-batching"] }),
      m("m4-load", "Load test, model card and CI", "Benchmarks, model card, Dockerfile and CI.", { deliverables: ["load test", "MODEL_CARD.md", "Dockerfile", "CI"], modules: ["api"], acceptance: ["Benchmark reports batched vs unbatched throughput"], tests: ["benchmark smoke"], risks: [], skills: ["docker", "testing"], dependsOn: ["m3-drift"] }),
    ],
    testPlan: { unit: ["PSI", "registry"], integration: ["API with batcher"], e2e: ["predict under concurrency"], failure: ["queue full", "bad artifact", "promotion failure"], performance: ["throughput/latency"], security: ["input validation", "artifact checksum"] },
  },
  {
    id: "hil-harness",
    title: "Hardware-in-the-loop test harness with a simulated sensor bus",
    pitch: "A host-side simulator of an SPI/I²C sensor bus plus a test harness that drives firmware logic through realistic fault scenarios in CI, without hardware.",
    problem: "Firmware bugs surface only on the bench; teams lack automated tests for sensor faults and timing.",
    primaryDomain: "Embedded systems", domains: ["Embedded", "Testing", "DevOps"], runtime: "python",
    skills: [{ id: "embedded", weight: 0.9 }, { id: "testing", weight: 1 }, { id: "ci", weight: 0.8 }, { id: "python", weight: 0.6 }, { id: "spi", weight: 0.6 }],
    leverages: ["stm32", "freertos", "spi", "sensor-calibration", "c"],
    newTechnologies: ["Bus-level device models", "deterministic virtual time", "CI for embedded logic"],
    users: "Firmware teams wanting fault-injection tests without hardware.",
    challenges: ["Register-accurate device models", "Deterministic scheduling of virtual time", "Fault injection (stuck bits, NACKs, timing jitter)"],
    deliverables: ["Bus simulator", "Device models", "Scenario DSL", "CI pipeline", "Fault catalogue"],
    components: [
      { name: "bus", responsibility: "Transaction-level SPI/I²C simulation" },
      { name: "devices", responsibility: "Register maps for IMU and barometer models" },
      { name: "scenarios", responsibility: "Declarative fault and timing scenarios" },
      { name: "harness", responsibility: "Runs firmware logic and asserts behaviour" },
    ],
    dataFlow: "Scenario → virtual clock → firmware logic calls bus → device models respond (with injected faults) → assertions.",
    externalDeps: ["pytest"], paidServices: [], hardware: [],
    risks: ["Overlaps the owner's existing embedded strengths: lower novelty"],
    portfolioValue: "Strengthens test automation and CI evidence on top of existing embedded experience.",
    depth: 0.7,
    decisions: [
      { decision: "Simulation level", choice: "Transaction-level", alternatives: ["Cycle-accurate", "Mocks per function"], tradeoffs: "Realistic enough for driver logic, fast enough for CI.", testing: "Golden traces for each device model." },
    ],
    dataModels: ["Transaction{addr,reg,data}", "DeviceModel{registers}", "Scenario{steps,faults}"],
    concurrency: "Discrete-event simulation on a virtual clock (deterministic).",
    security: "Scenario files validated; no code execution from scenarios.",
    observability: "Transaction traces exported for failed tests.",
    errorHandling: "Bus errors surfaced as exceptions the firmware logic must handle.",
    performance: "Simulated seconds per wall-clock second.",
    deployment: "Python package + GitHub Actions workflow.",
    milestones: [
      m("m1-bus", "Bus simulator and device models", "Transaction-level SPI bus with register-accurate devices.", { deliverables: ["bus", "devices"], modules: ["bus", "devices"], acceptance: ["Register reads/writes match datasheet-style maps"], tests: ["register access", "invalid address NACK"], risks: [], skills: ["embedded", "spi", "python"], dependsOn: [] }),
      m("m2-scenarios", "Scenarios and fault injection", "Declarative scenarios with virtual time and faults.", { deliverables: ["scenarios"], modules: ["scenarios"], acceptance: ["Faults fire at exact virtual times"], tests: ["stuck-bit fault", "timing jitter"], risks: [], skills: ["testing"], dependsOn: ["m1-bus"] }),
      m("m3-harness", "Firmware-logic harness and CI", "Run sample driver logic under scenarios in CI.", { deliverables: ["harness", "CI"], modules: ["harness"], acceptance: ["Driver retry logic handles NACKs within the spec"], tests: ["driver under faults"], risks: [], skills: ["ci", "testing", "embedded"], dependsOn: ["m2-scenarios"] }),
    ],
    testPlan: { unit: ["device registers"], integration: ["scenario runs"], e2e: ["CI pipeline"], failure: ["NACK", "stuck bits", "timeouts"], performance: ["sim speed"], security: ["scenario validation"] },
  },
];
