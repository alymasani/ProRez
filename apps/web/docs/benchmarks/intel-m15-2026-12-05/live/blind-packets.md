# Blinded pairs (HUMAN review pending)

Question: which presentation of the same candidate is more likely to merit initial interview advancement for this posting, and why? Record win/tie/loss, strength, reasons and any unsupported claim. Keys are in blind-key.*.json; do not open them before judging.

## m12-embedded: Embedded Software Engineering Intern

### Résumé 1

Riley Chen
Computer Engineering Student
riley.chen@example.com | +1 587 555 0199 | Calgary, AB | https://github.com/rileychen-example
Experience
Firmware Engineering Intern Northern Avionics Inc. Calgary, AB May 2025 – Dec. 2025
C, STM32F4, FreeRTOS, SPI, I2C, CAN, Python, pytest, cppcheck, GitLab CI
Wrote DMA-driven SPI and I2C drivers in C for STM32F4 sensor boards under FreeRTOS, freeing about 18% of CPU time previously spent polling
Built a pytest-driven hardware-in-the-loop rig that flashed firmware builds and replayed recorded CAN traffic, catching 6 regressions before release
Designed a priority-queue CAN message scheduler that eliminated dropped frames in bench tests at 1 Mbit/s bus load
Profiled power draw with a bench supply and logic analyzer, then moved idle tasks to tickless sleep, extending logger runtime from 9 to 13 hours on the test battery
Implemented a CRC-checked dual-bank bootloader update path and documented the recovery procedure for the test team
Reviewed 40+ merge requests and added cppcheck static analysis to the GitLab CI pipeline
Software Developer Co-op Prairie Grid Analytics Calgary, AB Jan. 2024 – Aug. 2024
Python, Docker, GitHub Actions
Containerized 4 services with Docker and configured GitHub Actions to run unit and integration tests on every pull request
Wrote a Python ETL job that validated and loaded 2 million daily meter readings and flagged malformed rows for review
Cut p95 dashboard load time from 4.2 s to 0.9 s by rewriting reporting queries with composite indexes and materialized views
Built FastAPI services that exposed PostgreSQL meter readings with pagination and role-based access for 3 customer portals
Teaching Assistant Example Polytechnic University Calgary, AB Sep. 2023 – Dec. 2023
C++
Led weekly labs for 35 students on trees, graphs, and hashing and wrote autograder tests for 4 assignments
Projects
Avionics Lead Polytechnic Rocketry Team Calgary, AB Sep. 2023 – Apr. 2025
C++, STM32, Python, LoRa
Led a 5-person avionics subteam through two competition seasons and owned flight computer firmware and the integration schedule
Implemented an extended Kalman filter that fused barometer and IMU data for apogee detection and validated it in simulation against 12 recorded flights
Built a LoRa telemetry link and Python ground-station decoder that streamed altitude and state data at 10 Hz during launches
Telemetry Dashboard Personal project Calgary, AB Sep. 2024 – Jan. 2025
Built a React/TypeScript dashboard to replay flight logs via WebSockets with synced charts and event markers
Wrote a Node.js API that stored parsed flight logs in PostgreSQL, with Jest integration tests
Sensor Anomaly Detection Machine Learning course project Calgary, AB Jan. 2025 – Apr. 2025
Python, PyTorch
Trained a PyTorch LSTM autoencoder on 400k industrial sensor windows to flag faults, achieving an F1 of 0.81 vs 0.67 for the isolation-forest baseline
Presented error analysis showing that most false positives came from sensor recalibration events
Skills
Languages: C, C++, Python
Embedded Systems: STM32, FreeRTOS, SPI, I2C, CAN
Testing & Tools: pytest, Git, GitHub Actions
Education
BSc Computer Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)

### Résumé 2

Riley Chen
Computer Engineering Student
riley.chen@example.com | +1 587 555 0199 | Calgary, AB | https://github.com/rileychen-example
Education
BSc Computer Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)
Experience
Firmware Engineering Intern Northern Avionics Inc. Calgary, AB May 2025 – Dec. 2025
C, C++, FreeRTOS, CAN, SPI, I2C
Wrote DMA-driven SPI and I2C drivers in C for STM32F4 sensor boards under FreeRTOS, freeing about 18% of CPU time previously spent polling
Profiled power draw with a bench supply and logic analyzer, then moved idle tasks to tickless sleep, extending logger runtime from 9 to 13 hours on the test battery
Built a hardware-in-the-loop firmware test rig with pytest that automated build flashing and replayed recorded CAN traffic, catching 6 regressions before release
Designed a priority-queue scheduler for CAN messages that eliminated dropped frames at 1 Mbit/s bus load in bench tests
Implemented a dual-bank bootloader update path with CRC checks and documented the recovery procedure for the test team
Reviewed 40+ merge requests and added static analysis (cppcheck) to the team's GitLab CI pipeline
Software Developer Co-op Prairie Grid Analytics Calgary, AB Jan. 2024 – Aug. 2024
Python, FastAPI, PostgreSQL, Docker, GitHub Actions, AWS
Wrote a Python ETL job that validated and loaded 2 million daily meter readings, flagging malformed rows for review
Built FastAPI services that exposed PostgreSQL meter readings through paginated endpoints with role-based access for 3 customer portals
Rewrote reporting queries using composite indexes and materialized views, cutting p95 dashboard load time from 4.2 s to 0.9 s
Added Redis caching for repeated tariff lookups, reducing database reads on that endpoint by roughly 70%
Teaching Assistant Example Polytechnic University Calgary, AB Sep. 2023 – Dec. 2023
C++, Java
Led weekly labs for 35 students on trees, graphs and hashing, and wrote autograder tests for 4 assignments
Projects
Avionics Lead Polytechnic Rocketry Team Calgary, AB Sep. 2023 – Apr. 2025
C++, Python, STM32, LoRa, KiCad
Built a LoRa telemetry link and Python ground-station decoder to stream altitude and state data at 10 Hz during student rocketry launches
Led a 5-person student avionics subteam through two competition seasons, owning the flight computer firmware and integration schedule
Implemented an extended Kalman filter for apogee detection by fusing barometer and IMU data, then validated it in simulation against 12 recorded flights
Skills
Languages: C, Python, C++
Embedded: FreeRTOS
Technologies: CAN, I2C, SPI
DevOps & Cloud: AWS
Awards
Dean's Honour List, Example Polytechnic University (2023, 2024)

---

## m12-backend: Backend Software Developer Co-op

### Résumé 1

Riley Chen
Computer Engineering Student
riley.chen@example.com | +1 587 555 0199 | Calgary, AB | https://github.com/rileychen-example
Education
BSc Computer Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)
Experience
Software Developer Co-op Prairie Grid Analytics Calgary, AB Jan. 2024 – Aug. 2024
Python, FastAPI, PostgreSQL, Docker, GitHub Actions, AWS, Redis
Built FastAPI services with pagination and role-based access to PostgreSQL meter readings for 3 customer portals
Rewrote PostgreSQL reporting queries with composite indexes and materialized views, cutting p95 dashboard load time from 4.2 s to 0.9 s
Containerized 4 services with Docker and configured GitHub Actions to run unit and integration tests on every pull request
Deployed services to AWS ECS with S3-backed exports and CloudWatch alarms, and wrote the team's on-call runbook
Added Redis caching for repeated tariff lookups, reducing database reads on that endpoint by roughly 70%
Wrote a Python ETL job that validated and loaded 2 million daily meter readings and flagged malformed rows for review
Firmware Engineering Intern Northern Avionics Inc. Calgary, AB May 2025 – Dec. 2025
Git, GitLab CI, Python, pytest, cppcheck, CAN, C, STM32, FreeRTOS
Built a pytest hardware-in-the-loop rig that flashed builds and replayed recorded CAN traffic, catching 6 regressions before release
Reviewed 40+ merge requests and added cppcheck static analysis to the team's GitLab CI pipeline
Designed a priority-queue CAN scheduler that eliminated dropped frames at 1 Mbit/s bus load in bench tests
Wrote DMA-driven SPI and I2C drivers in C for STM32F4 sensor boards under FreeRTOS, freeing about 18% of CPU time previously spent polling
Implemented CRC-checked dual-bank bootloader updates and documented recovery for the test team
Teaching Assistant Example Polytechnic University Calgary, AB Sep. 2023 – Dec. 2023
Java
Wrote autograder tests for 4 assignments and led weekly labs for 35 students on trees, graphs and hashing
Skills
Languages: Python, SQL, Go, Java, TypeScript
Backend & Data: PostgreSQL, FastAPI, Redis, Node.js, gRPC
Delivery & Testing: Docker, Git, AWS, GitHub Actions, pytest
Frontend: React, WebSockets
Projects
Telemetry Dashboard Personal project Calgary, AB Sep. 2024 – Jan. 2025
Node.js, PostgreSQL, Jest, React, TypeScript, WebSockets
Wrote a Node.js ingestion API that stored parsed flight logs in PostgreSQL, with integration tests in Jest
Built a React and TypeScript dashboard that replayed flight logs over WebSockets with synchronized charts and event markers
Replicated Key-Value Store Distributed Systems course project Calgary, AB Sep. 2025 – Dec. 2025
Go, gRPC
Implemented Raft leader election and log replication in Go with gRPC, passing the course's partition and crash tests
Added snapshotting that bounded log growth during a 50k-operation soak test
Sensor Anomaly Detection Machine Learning course project Calgary, AB Jan. 2025 – Apr. 2025
SQL, Python, pandas, PyTorch
Wrote SQL extraction queries, built a pandas feature pipeline, and tracked experiments in reproducible notebooks
Trained a PyTorch LSTM autoencoder on 400k sensor windows to flag faults, beating an isolation-forest baseline on F1 (0.81 vs 0.67)
Homelab Kubernetes Cluster Personal project Calgary, AB Oct. 2024 – Present
Automated image builds and rolling deploys with GitHub Actions and Bash, including a rollback step
Ran a 3-node k3s cluster on Linux with Helm-managed services, Prometheus metrics and Grafana dashboards

### Résumé 2

Riley Chen
Computer Engineering Student
riley.chen@example.com | +1 587 555 0199 | Calgary, AB | https://github.com/rileychen-example
Education
BSc Computer Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)
Experience
Firmware Engineering Intern Northern Avionics Inc. Calgary, AB May 2025 – Dec. 2025
Python, Git, C, C++, STM32, FreeRTOS
Built a pytest hardware-in-the-loop rig that flashed firmware builds and replayed recorded CAN traffic, catching 6 regressions before release
Reviewed 40+ merge requests and added static analysis (cppcheck) to the team's GitLab CI pipeline
Designed a CAN message scheduler using priority queues, eliminating dropped frames at 1 Mbit/s bus load in bench tests
Software Developer Co-op Prairie Grid Analytics Calgary, AB Jan. 2024 – Aug. 2024
Python, PostgreSQL, Docker, AWS, Redis, FastAPI
Wrote a Python ETL job that validated and loaded 2 million daily meter readings, flagging malformed rows for review
Built FastAPI services that exposed PostgreSQL meter-reading data to 3 customer portals, with pagination and role-based access
Containerized 4 services with Docker and configured GitHub Actions to run unit and integration tests on every pull request
Added Redis caching for repeated tariff lookups, reducing database reads on that endpoint by roughly 70%
Deployed services to AWS ECS with S3-backed exports and CloudWatch alarms, and wrote the on-call runbook the team used
Rewrote reporting queries using composite indexes and materialized views, cutting p95 dashboard load time from 4.2 s to 0.9 s
Projects
Telemetry Dashboard Personal project Calgary, AB Sep. 2024 – Jan. 2025
TypeScript, React, PostgreSQL, Node.js, WebSockets
Built a Node.js ingestion API for a personal flight-log dashboard, storing parsed logs in PostgreSQL and covering the API with Jest integration tests
Built a React and TypeScript dashboard that replayed flight logs over WebSockets and kept charts and event markers synchronized during playback
Avionics Lead Polytechnic Rocketry Team Calgary, AB Sep. 2023 – Apr. 2025
Python, C++, STM32, LoRa, KiCad
Built a LoRa telemetry link and Python ground-station decoder for a student rocketry team, streaming altitude and state data at 10 Hz during launches
Implemented an extended Kalman filter for apogee detection by fusing barometer and IMU data, then validated it in simulation against 12 recorded flights
Replicated Key-Value Store Distributed Systems course project Calgary, AB Sep. 2025 – Dec. 2025
Go, gRPC
Implemented Raft leader election and log replication in Go with gRPC for a distributed systems course project, passing the course's partition and crash tests
Added snapshotting to a replicated key-value store for a distributed systems course project, bounding log growth during a 50k-operation soak test
Sensor Anomaly Detection Machine Learning course project Calgary, AB Jan. 2025 – Apr. 2025
Python, SQL, PyTorch, scikit-learn, pandas, NumPy
Wrote SQL extraction queries and built a pandas feature pipeline for a sensor anomaly detection course project, tracking experiments in reproducible notebooks
Trained a PyTorch LSTM autoencoder on 400k sensor windows to flag faults for a machine learning course project, outperforming an isolation-forest baseline on F1 (0.81 vs 0.67)
Skills
Languages: Go, Python, SQL
DevOps & Cloud: Docker, AWS
Databases: PostgreSQL
Frameworks: React, Redis

---

## m15-rivian-like-de: Data Engineering Intern

### Résumé 1

Avery Kim
Engineering Student
avery.kim@example.com | +1 587 555 0142 | Calgary, AB | https://github.com/example-user
Education
BSc Software Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)
Experience
Business Systems Intern Synthetic Power Corp. Calgary, AB May 2025 – Aug. 2025
Power Automate, SQL, Python, Power BI, SharePoint, Excel
Wrote SQL reconciliation queries to compare SharePoint list exports with the finance database and flag mismatched records for review
Rebuilt a Power Automate approval workflow for monthly vendor files, reducing memory use from about 2–3 GB to about 600 MB and runtime from about 2 minutes to 15 seconds
Built a Power BI report that the operations lead used to review workflow volumes each week
Wrote run books for 5 automations and handed the automations over to the support team
Security Operations Co-op Synthetic Telecom Calgary, AB Jan. 2024 – Aug. 2024
Python, SOAR, REST APIs, Splunk, JSON
Wrote Python playbooks in the SOAR platform that enriched phishing alerts through 3 REST APIs, cutting manual triage steps for analysts
Maintained SOAR playbook unit tests and fixed parsing bugs reported by analysts
Parsed Splunk search results into structured JSON to support automated case creation
Lab Assistant Example Polytechnic University Calgary, AB Sep. 2023 – Dec. 2023
Excel
Prepared equipment and tracked inventory in Excel for 4 first-year labs
Projects
Transit Ridership Analysis Data science course project Calgary, AB Jan. 2025 – Apr. 2025
Python, SQL, Tableau, pandas, PostgreSQL
Built pandas cleaning steps to remove duplicate and malformed trip records before analysis in a transit ridership course project
Presented Tableau dashboards comparing ridership recovery across transit routes for a data science course project
Loaded 3 years of open transit ridership data into PostgreSQL
Personal Finance Tracker Personal project Calgary, AB Sep. 2024 – Dec. 2024
TypeScript, React, Node.js, SQLite
Built a personal finance app with React and Node.js that imports bank CSV exports into SQLite and categorizes transactions using editable rules
Skills
Languages: Python, SQL
Technologies: Power Automate, Tableau, Excel, JSON, Node.js, PostgreSQL, React, REST APIs
Tools: Power BI
ML & Data: pandas
Awards
Engineering Students' Society Award (2024)

### Résumé 2

Avery Kim
Engineering Student
avery.kim@example.com | +1 587 555 0142 | Calgary, AB | https://github.com/example-user
Education
BSc Software Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)
Experience
Business Systems Intern Synthetic Power Corp. Calgary, AB May 2025 – Aug. 2025
SQL, Power Automate, SharePoint, Power BI
Wrote SQL queries to reconcile SharePoint list exports against the finance database and flag mismatched records for review
Rebuilt a Power Automate approval workflow for monthly vendor files, reducing memory use from about 2–3 GB to about 600 MB and runtime from about 2 minutes to 15 seconds
Built a Power BI report on workflow volumes that the operations lead used in weekly reviews
Documented 5 automations in run books and handed them over to the support team
Security Operations Co-op Synthetic Telecom Calgary, AB Jan. 2024 – Aug. 2024
Python, SOAR, REST APIs, Splunk, JSON
Wrote Python SOAR playbooks that enriched phishing alerts through 3 REST APIs, reducing manual triage steps for analysts
Parsed Splunk search results into structured JSON for automated case creation
Maintained playbook unit tests and fixed parsing bugs reported by analysts
Lab Assistant Example Polytechnic University Calgary, AB Sep. 2023 – Dec. 2023
Prepared lab equipment and tracked inventory in Excel for 4 first-year labs
Projects
Transit Ridership Analysis Data science course project Calgary, AB Jan. 2025 – Apr. 2025
Python, pandas, SQL, PostgreSQL, Tableau
Loaded 3 years of open transit ridership data into PostgreSQL and wrote SQL views for weekday and seasonal trends in a course project
Built pandas cleaning steps to remove duplicate and malformed trip records before analysis
Presented Tableau dashboards comparing ridership recovery across routes
Personal Finance Tracker Personal project Calgary, AB Sep. 2024 – Dec. 2024
Node.js, SQLite
Built a personal finance app with React and Node.js that imports bank CSV exports into SQLite and categorizes transactions using editable rules
Skills
Languages: Python, SQL
Data Processing & Databases: pandas, PostgreSQL, SQLite
Reporting & Automation: Power BI, Tableau, Power Automate

---

## m12-h-systems: Systems Software Intern

### Résumé 1

Riley Chen
Computer Engineering Student
riley.chen@example.com | +1 587 555 0199 | Calgary, AB | https://github.com/rileychen-example
Education
BSc Computer Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)
Experience
Firmware Engineering Intern Northern Avionics Inc. Calgary, AB May 2025 – Dec. 2025
C++, C, STM32, FreeRTOS, CAN, SPI
Designed a priority-queue scheduler for CAN messages that eliminated dropped frames at 1 Mbit/s bus load in bench tests
Built a pytest hardware-in-the-loop rig that flashed firmware builds and replayed recorded CAN traffic, catching 6 regressions before release
Profiled power draw with a bench supply and logic analyzer, then moved idle tasks to tickless sleep, extending logger runtime from 9 to 13 hours on the test battery
Wrote DMA-driven SPI and I2C drivers in C for STM32F4 sensor boards under FreeRTOS, freeing about 18% of CPU time previously spent polling
Implemented a dual-bank bootloader update path with CRC checks and documented the recovery procedure for the test team
Reviewed 40+ merge requests and added static analysis (cppcheck) to the team's GitLab CI pipeline
Software Developer Co-op Prairie Grid Analytics Calgary, AB Jan. 2024 – Aug. 2024
Linux, Python, FastAPI, PostgreSQL, Docker, GitHub Actions
Wrote a Python ETL job that validated and loaded 2 million daily meter readings, flagging malformed rows for review
Reduced database reads on the tariff lookup endpoint by roughly 70% by caching repeated lookups in Redis
Deployed data API services to AWS ECS with S3-backed exports and CloudWatch alarms, and wrote the on-call runbook used by the team
Built FastAPI services that exposed PostgreSQL meter readings to 3 customer portals, with pagination and role-based access
Containerized 4 services with Docker and configured GitHub Actions to run unit and integration tests on every pull request
Rewrote slow reporting queries with composite indexes and materialized views
Projects
Replicated Key-Value Store Distributed Systems course project Calgary, AB Sep. 2025 – Dec. 2025
Go, gRPC
Implemented Raft leader election and log replication in Go with gRPC for a course key-value store. Passed partition and crash tests and used snapshotting to bound log growth during a 50k-operation soak test
Homelab Kubernetes Cluster Personal project Calgary, AB Oct. 2024 – Present
Linux, Kubernetes, k3s, Helm, Prometheus, Grafana
Run a 3-node k3s cluster on Linux with Helm-managed services, Prometheus metrics and Grafana dashboards
Automated image builds and rolling deployments for a Kubernetes homelab using GitHub Actions and Bash, including a rollback step
Avionics Lead Polytechnic Rocketry Team Calgary, AB Sep. 2023 – Apr. 2025
C++, STM32, Python, LoRa, KiCad
Implemented an extended Kalman filter that fused barometer and IMU data for apogee detection, validating it in simulation against 12 recorded flights
Built a LoRa telemetry link and Python ground-station decoder that streamed altitude and state data at 10 Hz during student launches
Skills
Languages: Go, C++, Bash, C
Technologies: Linux, gRPC, CAN
DevOps & Cloud: AWS
Awards
Dean's Honour List, Example Polytechnic University (2023, 2024)

### Résumé 2

Riley Chen
Computer Engineering Student
riley.chen@example.com | +1 587 555 0199 | Calgary, AB | https://github.com/rileychen-example
Projects
Replicated Key-Value Store Distributed Systems course project Calgary, AB Sep. 2025 – Dec. 2025
Go, gRPC
Implemented Raft leader election and log replication in Go with gRPC, passing the course's partition and crash tests
Added snapshotting that bounded log growth during a 50k-operation soak test
Homelab Kubernetes Cluster Personal project Calgary, AB Oct. 2024 – Present
Linux, k3s, Kubernetes, Helm, Prometheus, Grafana, Bash, GitHub Actions
Ran a 3-node k3s cluster on Linux with Helm-managed services, Prometheus metrics and Grafana dashboards
Automated image builds and rolling deploys with GitHub Actions and Bash scripts, including a rollback step
Avionics Lead Polytechnic Rocketry Team Calgary, AB Sep. 2023 – Apr. 2025
C++, STM32, Python, LoRa
Built a LoRa telemetry link and Python ground-station decoder that streamed altitude and state data at 10 Hz during launches
Led a 5-person avionics subteam for two seasons, owning flight computer firmware and the integration schedule
Implemented an extended Kalman filter that fused barometer and IMU data for apogee detection, then validated it in simulation against 12 recorded flights
Experience
Firmware Engineering Intern Northern Avionics Inc. Calgary, AB May 2025 – Dec. 2025
C, C++, STM32, FreeRTOS, CAN, SPI, I2C, Python, pytest, cppcheck, GitLab CI
Built a pytest hardware-in-the-loop rig that flashed builds and replayed recorded CAN traffic, catching 6 regressions before release
Designed a priority-queue CAN scheduler that eliminated dropped frames at 1 Mbit/s bus load in bench tests
Wrote DMA-driven SPI and I2C drivers in C for STM32F4 sensor boards under FreeRTOS, freeing about 18% of CPU time previously spent polling
Implemented a CRC-checked dual-bank bootloader update path and documented the recovery procedure for the test team
Profiled power draw with a bench supply and logic analyzer, then moved idle tasks to tickless sleep, extending logger runtime from 9 to 13 hours on the test battery
Reviewed 40+ merge requests and added cppcheck static analysis to the team's GitLab CI pipeline
Software Developer Co-op Prairie Grid Analytics Calgary, AB Jan. 2024 – Aug. 2024
Python, FastAPI, PostgreSQL, Redis, Docker, GitHub Actions, Linux
Cut p95 dashboard load time from 4.2 s to 0.9 s by rewriting reporting queries with composite indexes and materialized views
Deployed services to AWS ECS with S3-backed exports and CloudWatch alarms, and wrote the team's on-call runbook
Added Redis caching for repeated tariff lookups, reducing database reads on that endpoint by roughly 70%
Built FastAPI services that exposed PostgreSQL meter-reading data with pagination and role-based access for 3 customer portals
Wrote a Python ETL job that validated and loaded 2 million daily meter readings, flagging malformed rows for review
Containerized 4 services with Docker and configured GitHub Actions to run unit and integration tests on every pull request
Teaching Assistant Example Polytechnic University Calgary, AB Sep. 2023 – Dec. 2023
C++
Led weekly labs for 35 students on trees, graphs and hashing, and wrote autograder tests for 4 assignments
Skills
Languages: Go, C++, C, Python, SQL, Bash
Systems & Infrastructure: Linux, gRPC, Docker, Kubernetes, AWS, Helm, Prometheus, Grafana
Backend & Testing: PostgreSQL, Redis, FastAPI, pytest, GitHub Actions
Education
BSc Computer Engineering Example Polytechnic University Calgary, AB Sep. 2022 – Apr. 2027 (expected)
