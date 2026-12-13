/**
 * M20 A3 proof-of-concept fixture: a controlled React 19 application form (synthetic, no candidate data).
 * Bundled by poc.mts with esbuild into an IIFE and served on a routed ATS-looking URL.
 */
import { useState } from "react";
import { createRoot } from "react-dom/client";

function App() {
  const [first, setFirst] = useState("");
  const [about, setAbout] = useState("");
  const [country, setCountry] = useState("");
  const [relocate, setRelocate] = useState("");
  const [terms, setTerms] = useState(false);
  const [combo, setCombo] = useState("");
  const [comboOpen, setComboOpen] = useState(false);
  const [files, setFiles] = useState<string>("");
  const [submits, setSubmits] = useState(0);
  const options = ["Canada", "United States", "Mexico"];
  return (
    <form id="app" onSubmit={(e) => { e.preventDefault(); setSubmits((n) => n + 1); }}>
      <label htmlFor="first">First name</label>
      <input id="first" name="first_name" value={first} onChange={(e) => setFirst(e.target.value)} />
      <label htmlFor="about">About you</label>
      <textarea id="about" value={about} onChange={(e) => setAbout(e.target.value)} />
      <label htmlFor="country">Country</label>
      <select id="country" value={country} onChange={(e) => setCountry(e.target.value)}>
        <option value="">Select…</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
      <fieldset>
        <legend>Are you willing to relocate?</legend>
        <label><input type="radio" name="relocate" value="yes" checked={relocate === "yes"} onChange={() => setRelocate("yes")} /> Yes</label>
        <label><input type="radio" name="relocate" value="no" checked={relocate === "no"} onChange={() => setRelocate("no")} /> No</label>
      </fieldset>
      {relocate === "yes" && (<><label htmlFor="where">Preferred city</label><input id="where" /></>)}
      <label><input type="checkbox" id="terms" checked={terms} onChange={(e) => setTerms(e.target.checked)} /> I agree to the terms</label>
      <div>
        <label id="combo-label">School</label>
        <div role="combobox" aria-labelledby="combo-label" aria-expanded={comboOpen} aria-controls="combo-list" tabIndex={0} id="combo" onClick={() => setComboOpen((o) => !o)}>{combo || "Choose…"}</div>
        {comboOpen && (
          <ul role="listbox" id="combo-list">
            {["University of Calgary", "University of Waterloo"].map((s) => <li role="option" aria-selected={combo === s} key={s} onClick={() => { setCombo(s); setComboOpen(false); }}>{s}</li>)}
          </ul>
        )}
      </div>
      <label htmlFor="resume">Resume</label>
      <input id="resume" type="file" accept=".pdf,.docx" onChange={(e) => setFiles([...(e.target.files ?? [])].map((f) => `${f.name}:${f.size}:${f.type}`).join(","))} />
      <input id="auto-submit" placeholder="typing here submits (hostile)" onChange={(e) => { if (e.target.value) (e.target.form as HTMLFormElement).requestSubmit(); }} />
      <button type="submit">Submit application</button>
      <pre id="state">{JSON.stringify({ first, about, country, relocate, terms, combo, files, submits })}</pre>
    </form>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
