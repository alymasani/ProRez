import { describe, expect, it } from "vitest";
import { technicalInternship, type TechnicalJob } from "./technical";
import { technicalNote } from "./alerts";

const job = (title: string, description = "", jobType = "internship"): TechnicalJob =>
  ({ title, description, jobType, summary: "", responsibilities: [], qualifications: [] });
const area = (title: string, description = "", jobType = "internship") => technicalInternship(job(title, description, jobType))?.area ?? null;

describe("technical internship eligibility", () => {
  it("recognises the reported regression titles", () => {
    expect(area("Intern, Data Scientist - Summer 2027")).toBe("data");
    expect(area("Intern, Data Analytics Engineering - Summer 2027")).toBe("data");
    expect(area("FPGA Digital Design Engineering Intern (May 2027) (4 months)")).toBe("fpga");
    // Systems engineering counts only with computing work in the description.
    expect(area("Systems Engineering Intern (May 2027) (8-16 months)", "Develop Python tools and MATLAB models for satellite software integration.")).toBe("systems");
    expect(area("Systems Engineering Intern (May 2027) (8-16 months)", "Support mechanical design reviews and supplier meetings.")).toBeNull();
  });

  it("covers the software and computing areas the owner listed", () => {
    expect(area("Backend Developer Co-op", "", "co_op")).toBe("software");
    expect(area("Full-Stack Developer Intern")).toBe("software");
    expect(area("Front End Web Developer Intern")).toBe("software");
    expect(area("Firmware Engineering Intern")).toBe("embedded");
    expect(area("Computer Engineering Intern")).toBe("computer_engineering");
    expect(area("Machine Learning Intern")).toBe("ai_ml");
    expect(area("Data Engineering Intern - AI & Analytics (May - December 2027)")).toBe("ai_ml");
    expect(area("Robotics Software Intern")).toBe("robotics");
    expect(area("Autonomous Systems Co-op", "", "co_op")).toBe("robotics");
    expect(area("Cybersecurity Analyst Intern")).toBe("security");
    expect(area("Cloud Engineering Co-op", "", "co_op")).toBe("cloud_devops");
    expect(area("DevOps Intern")).toBe("cloud_devops");
    expect(area("QA Automation Intern")).toBe("testing");
    expect(area("Software Test Engineer Co-op", "", "co_op")).toBe("testing");
    expect(area("Research Intern - Perception", "")).toBe("robotics");
    expect(area("Undergraduate Research Intern", "Implement deep learning models in Python and PyTorch and run experiments on Linux.")).toBe("research");
  });

  it("accepts a generic early-career title only for hands-on computing work", () => {
    expect(area("Engineering Intern - Fall 2027", "Write Python and SQL scripts to automate data pipelines.")).toBe("software");
    expect(area("Technology Co-op", "Build React and Node.js features and write unit tests.", "co_op")).toBe("software");
    expect(area("Technology Co-op", "Occasionally document API changes.", "co_op")).toBeNull();
  });

  it("does not include every engineering internship", () => {
    expect(area("Engineering Intern - Environment & Sustainability", "Support environmental site assessments using Excel.")).toBeNull();
    expect(area("Part time- Co-Op Process Coordinator", "Coordinate process documentation.", "co_op")).toBeNull();
    expect(area("Mechanical Engineering Intern", "SolidWorks design and prototype testing.")).toBeNull();
    // Another discipline with incidental software mentions stays out; a software title word inside it counts.
    expect(area("Civil Engineering Intern", "Use AutoCAD, Python scripts and Excel for drawings and algorithms.")).toBeNull();
    expect(area("Electrical Engineering Intern - Embedded Firmware")).toBe("embedded");
    expect(area("Marketing Intern", "Social media campaigns.")).toBeNull();
    expect(area("Cloud Sales Intern")).toBeNull();
    expect(area("Web Content Coordinator Intern")).toBeNull();
    // Saved-posting regressions from the 2026-12-10 dry run: design and analog-circuit roles are not computing roles.
    expect(area("Product Design Intern for AI and Human Agents Platform")).toBeNull();
    expect(area("Analog Mixed Signal Engineer Intern (Toronto)", "Circuit design with Cadence, Python scripting, SPICE simulation, algorithms.")).toBeNull();
    expect(area("Stagiaire en programmation UI / UI programming intern")).toBe("software");
  });

  it("is limited to internships and co-ops", () => {
    expect(area("Software Engineer I, Backend", "", "junior")).toBeNull();
    expect(area("Data Scientist", "", "new_grad")).toBeNull();
    expect(area("Software Developer Co-op Student", "", "junior")).toBe("software");
  });

  it("reports missing and present scores accurately", () => {
    expect(technicalNote({ area: "data", score: null, category: null })).toBe("Data engineering and analytics. Not scored yet by ProRez recommendations.");
    expect(technicalNote({ area: "fpga", score: 57.9, category: "not_relevant" })).toBe("FPGA and digital design. ProRez relevance 58% (Outside your focus).");
  });
});
