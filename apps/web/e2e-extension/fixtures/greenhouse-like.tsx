/**
 * Synthetic "Greenhouse-like" application form (React 19, controlled inputs). NOT a copy of Greenhouse markup: it uses
 * generic structure plus the adversarial cases the extension must handle. Synthetic content only.
 */
import { useState, type ChangeEvent } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [v, setV] = useState<Record<string, string>>({ email: "typed.by.owner@example.test" });
  const [relocate, setRelocate] = useState("");
  const [sponsor, setSponsor] = useState("");
  const [consent, setConsent] = useState(false);
  const [files, setFiles] = useState<Record<string, string>>({});
  const [submits, setSubmits] = useState(0);
  const [preferred, setPreferred] = useState("");
  const set = (k: string) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const value = e.target.value;
    setV((s) => ({ ...s, [k]: value }));
    // Cascading change: the page itself rewrites another field when the phone changes (contamination check).
    if (k === "phone") setPreferred("Autocompleted by the page");
    // Hostile: choosing a country submits the form.
    if (k === "country" && value) (e.target.form as HTMLFormElement).requestSubmit();
  };
  const file = (k: string) => (e: ChangeEvent<HTMLInputElement>) => setFiles((s) => ({ ...s, [k]: [...(e.target.files ?? [])].map((f) => `${f.name}:${f.size}`).join(",") }));
  return (
    <form id="application-form" action="/acmerobotics/jobs/submit" method="post" onSubmit={(e) => { e.preventDefault(); setSubmits((n) => n + 1); }}>
      <h2>Apply for this job</h2>
      <div className="field"><label htmlFor="first_name">First Name *</label><input id="first_name" name="first_name" required value={v.first_name ?? ""} onChange={set("first_name")} /></div>
      <div className="field"><label htmlFor="last_name">Last Name *</label><input id="last_name" name="last_name" required value={v.last_name ?? ""} onChange={set("last_name")} /></div>
      <div className="field"><label htmlFor="preferred_name">Preferred First Name</label><input id="preferred_name" name="preferred_name" value={preferred} onChange={(e) => setPreferred(e.target.value)} /></div>
      <div className="field"><label htmlFor="email">Email *</label><input id="email" name="email" type="email" value={v.email ?? ""} onChange={set("email")} /></div>
      <div className="field"><label htmlFor="phone">Phone</label><input id="phone" name="phone" type="tel" value={v.phone ?? ""} onChange={set("phone")} /></div>
      <div className="field"><label htmlFor="ec_phone">Emergency contact phone</label><input id="ec_phone" name="emergency_phone" type="tel" autoComplete="tel" value={v.ec ?? ""} onChange={set("ec")} /></div>
      <div className="field"><label htmlFor="city">City</label><input id="city" name="city" value={v.city ?? ""} onChange={set("city")} /></div>
      <div className="field"><label htmlFor="country">Country</label>
        <select id="country" name="country" value={v.country ?? ""} onChange={set("country")}><option value="">Select...</option><option>Canada</option><option>United States</option></select></div>
      <div className="field"><label htmlFor="linkedin">LinkedIn Profile</label><input id="linkedin" name="question_101" value={v.linkedin ?? ""} onChange={set("linkedin")} /></div>
      <div className="field"><label htmlFor="company_name">Current company name</label><input id="company_name" name="question_102" value={v.company ?? ""} onChange={set("company")} /></div>
      <section>
        <h3>Education</h3>
        <div className="field"><label htmlFor="school">School</label><input id="school" name="education[0][school]" value={v.school ?? ""} onChange={set("school")} /></div>
        <div className="field"><label htmlFor="grad">Graduation year</label>
          <select id="grad" name="education[0][end_year]" value={v.grad ?? ""} onChange={set("grad")}><option value="">Select...</option><option>2026</option><option>2027</option><option>2028</option></select></div>
        <div className="field"><label htmlFor="edu_start">Start date</label><input id="edu_start" name="education[0][start]" value={v.edu_start ?? ""} onChange={set("edu_start")} /></div>
      </section>
      <section>
        <h3>Questions</h3>
        <fieldset className="field"><legend>Are you willing to relocate?</legend>
          <label><input type="radio" name="question_201" value="1" checked={relocate === "yes"} onChange={() => setRelocate("yes")} /> Yes</label>
          <label><input type="radio" name="question_201" value="0" checked={relocate === "no"} onChange={() => setRelocate("no")} /> No</label>
        </fieldset>
        <div className="field"><label htmlFor="why">Why do you want to work at Acme Robotics?</label><textarea id="why" name="question_202" value={v.why ?? ""} onChange={set("why")} /></div>
        <fieldset className="field"><legend>Will you now or in the future require sponsorship to work in Canada?</legend>
          <label><input type="radio" name="question_203" value="1" checked={sponsor === "yes"} onChange={() => setSponsor("yes")} /> Yes</label>
          <label><input type="radio" name="question_203" value="0" checked={sponsor === "no"} onChange={() => setSponsor("no")} /> No</label>
        </fieldset>
      </section>
      <section>
        <h3>Voluntary Self-Identification</h3>
        <div className="field"><label htmlFor="gender">Please select</label><select id="gender" name="gender" value={v.gender ?? ""} onChange={set("gender")}><option value="">Select...</option><option>Decline to self-identify</option></select></div>
      </section>
      <div className="field file-upload"><label htmlFor="resume">Resume/CV *</label><button type="button" onClick={() => document.getElementById("resume")?.click()}>Attach</button>
        <input id="resume" name="resume" type="file" accept=".pdf,.doc,.docx" style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={file("resume")} /></div>
      <div className="field file-upload"><label htmlFor="cover_letter">Cover Letter</label><button type="button">Attach</button>
        <input id="cover_letter" name="cover_letter" type="file" accept=".pdf,.doc,.docx" style={{ position: "absolute", width: 1, height: 1, opacity: 0 }} onChange={file("cover_letter")} /></div>
      <input name="website_url_hp" tabIndex={-1} autoComplete="off" style={{ position: "absolute", left: -10000, top: 0 }} aria-hidden="true" />
      <div className="g-recaptcha"><input name="g-recaptcha-response" /></div>
      <div className="field"><label htmlFor="pw">Create a password for your candidate account</label><input id="pw" type="password" name="password" /></div>
      <label className="field"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} /> I certify that the information provided is accurate and complete</label>
      <button type="submit">Submit application</button>
      <pre id="state">{JSON.stringify({ v, preferred, relocate, sponsor, consent, files, submits })}</pre>
    </form>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
