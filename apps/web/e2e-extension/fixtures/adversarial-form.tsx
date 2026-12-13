/**
 * Synthetic adversarial application form (React 19, controlled inputs) for the M20 release-candidate tests. Generic
 * markup, not any provider's: applicant vs employer names, extensions and country codes, changed dropdown options, an
 * owner-typed value, repeated education/employment blocks, a date picker, a checkbox group, a conditional question, a
 * field the page re-creates when another one changes, sensitive and consent controls, a résumé already chosen by the
 * owner, an embedded frame, and a hostile page script that forges messages. Synthetic content only.
 */
import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [v, setV] = useState<Record<string, string>>({ city: "Edmonton" });
  const [relocate, setRelocate] = useState("");
  const [entitled, setEntitled] = useState("");
  const [alerts, setAlerts] = useState(false);
  const [langs, setLangs] = useState<string[]>([]);
  const [files, setFiles] = useState<Record<string, string>>({ resume: "owner_chosen_resume.pdf:16" });
  const [submits, setSubmits] = useState(0);
  const [linkedinKey, setLinkedinKey] = useState(0);
  const resumeRef = useRef<HTMLInputElement>(null);
  const set = (k: string) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const value = e.target.value;
    setV((s) => ({ ...s, [k]: value }));
    // Dynamic replacement: changing the phone re-creates the LinkedIn input (new DOM node, value kept in state).
    if (k === "phone") setLinkedinKey((n) => n + 1);
  };
  const fileState = (k: string, list: FileList | null) => setFiles((s) => ({ ...s, [k]: [...(list ?? [])].map((f) => `${f.name}:${f.size}`).join(",") }));
  // The owner already chose a résumé before opening ProRez.
  useEffect(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["owner's own file"], "owner_chosen_resume.pdf", { type: "application/pdf" }));
    resumeRef.current!.files = dt.files; // state already records it (initial value)
  }, []);
  return (
    <form id="application-form" action="/acmerobotics/jobs/submit" method="post" onSubmit={(e) => { e.preventDefault(); setSubmits((n) => n + 1); }}>
      <h2>Application</h2>
      <div className="field"><label htmlFor="full_name">Your full name</label><input id="full_name" name="full_name" value={v.full_name ?? ""} onChange={set("full_name")} /></div>
      <div className="field"><label htmlFor="hiring_company">Name of hiring company</label><input id="hiring_company" name="hiring_company" value={v.hiring_company ?? ""} onChange={set("hiring_company")} /></div>
      <div className="field"><label htmlFor="phone">Phone</label><input id="phone" name="phone" type="tel" value={v.phone ?? ""} onChange={set("phone")} /></div>
      <div className="field"><label htmlFor="phone_ext">Phone extension</label><input id="phone_ext" name="phone_ext" value={v.phone_ext ?? ""} onChange={set("phone_ext")} /></div>
      <div className="field"><label htmlFor="cc">Country code</label><select id="cc" name="cc" value={v.cc ?? ""} onChange={set("cc")}><option value="">Select...</option><option>+1</option><option>+44</option></select></div>
      <div className="field"><label htmlFor="linkedin">LinkedIn Profile</label><input key={linkedinKey} id="linkedin" name="linkedin" value={v.linkedin ?? ""} onChange={set("linkedin")} /></div>
      <div className="field"><label htmlFor="city">City</label><input id="city" name="city" value={v.city ?? ""} onChange={set("city")} /></div>
      <div className="field"><label htmlFor="country">Country</label>
        <select id="country" name="country" value={v.country ?? ""} onChange={set("country")}><option value="">Select...</option><option>CA - Canada</option><option>US - United States</option></select></div>
      <section>
        <h3>Education</h3>
        <div className="field"><label htmlFor="school0">School</label><input id="school0" name="education[0][school]" value={v.school0 ?? ""} onChange={set("school0")} /></div>
        <div className="field"><label htmlFor="school1">School</label><input id="school1" name="education[1][school]" value={v.school1 ?? ""} onChange={set("school1")} /></div>
        <div className="field"><label htmlFor="grad_date">Expected graduation date</label><input id="grad_date" name="education[0][grad_date]" type="date" value={v.grad_date ?? ""} onChange={set("grad_date")} /></div>
      </section>
      <section>
        <h3>Work experience</h3>
        <div className="field"><label htmlFor="emp_company">Company</label><input id="emp_company" name="employment[0][company]" value={v.emp_company ?? ""} onChange={set("emp_company")} /></div>
        <div className="field"><label htmlFor="emp_title">Title</label><input id="emp_title" name="employment[0][title]" value={v.emp_title ?? ""} onChange={set("emp_title")} /></div>
        <div className="field"><label htmlFor="emp_start">Start date</label><input id="emp_start" name="employment[0][start]" value={v.emp_start ?? ""} onChange={set("emp_start")} /></div>
      </section>
      <fieldset className="field"><legend>Which languages do you know?</legend>
        {["TypeScript", "Go"].map((l) => <label key={l}><input type="checkbox" name="langs" value={l} checked={langs.includes(l)} onChange={(e) => setLangs((s) => e.target.checked ? [...s, l] : s.filter((x) => x !== l))} /> {l}</label>)}
      </fieldset>
      <fieldset className="field"><legend>Are you willing to relocate?</legend>
        <label><input type="radio" name="relocate" value="1" checked={relocate === "yes"} onChange={() => setRelocate("yes")} /> Yes</label>
        <label><input type="radio" name="relocate" value="0" checked={relocate === "no"} onChange={() => setRelocate("no")} /> No</label>
      </fieldset>
      {relocate === "yes" && <div className="field"><label htmlFor="cities">Which cities would you consider?</label><textarea id="cities" name="cities" value={v.cities ?? ""} onChange={set("cities")} /></div>}
      <fieldset className="field"><legend>Are you legally entitled to work in Canada?</legend>
        <label><input type="radio" name="entitled" value="1" checked={entitled === "yes"} onChange={() => setEntitled("yes")} /> Yes</label>
        <label><input type="radio" name="entitled" value="0" checked={entitled === "no"} onChange={() => setEntitled("no")} /> No</label>
      </fieldset>
      <label className="field"><input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} /> Subscribe to job alerts</label>
      <div className="field file-upload"><label htmlFor="resume">Resume</label>
        <input ref={resumeRef} id="resume" name="resume" type="file" accept=".pdf" onChange={(e) => fileState("resume", e.target.files)} /></div>
      <iframe title="Additional questions" srcDoc="<label>Embedded question <input name='embedded'></label>" style={{ width: 400, height: 80 }} />
      <button type="submit">Submit application</button>
      <pre id="state">{JSON.stringify({ v, relocate, entitled, alerts, langs, files, submits })}</pre>
    </form>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
