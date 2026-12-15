import { expect, test, type Page } from "@playwright/test";
import { allowedReadOnlyPost, approvalHash, bundleInspector, graphqlOperation, scanPage, type BlockedWrite } from "../scripts/m20/stage1-core";

const page = (title: string, body: string, script = "") => `<!doctype html><html><head><title>${title}</title><style>.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}</style></head><body>${body}<script>${script}</script></body></html>`;

const LEVER = page("Lever-like", `
<h2>Submit your application</h2>
<form class="application-form" action="/example/apply">
  <ul>
    <li class="application-question"><label class="application-label" for="n">Full name *</label><input id="n" name="name" required></li>
    <li class="application-question"><label class="application-label" for="e">Email *</label><input id="e" name="email" type="email" required></li>
    <li class="application-question"><label class="application-label" for="p">Phone</label><input id="p" name="phone" type="tel"></li>
    <li class="application-question"><label class="application-label" for="li">LinkedIn URL</label><input id="li" name="urls[LinkedIn]" type="url"></li>
    <li class="application-question resume-upload"><label class="application-label" for="r">Resume/CV *</label><input id="r" class="sr" type="file" name="resume" accept=".pdf,.docx" required><span>Attach resume</span></li>
    <li class="application-question"><fieldset><legend>Which offices could you work from?</legend>
      <label><input type="checkbox" name="cards[loc][field0]" value="Calgary">Calgary</label><label><input type="checkbox" name="cards[loc][field0]" value="Toronto">Toronto</label></fieldset></li>
    <li class="application-question"><fieldset><legend>Will you now or in the future require sponsorship?</legend>
      <label><input type="radio" name="cards[spon][field0]" value="Yes">Yes</label><label><input type="radio" name="cards[spon][field0]" value="No">No</label></fieldset></li>
    <li class="application-question"><label class="application-label" id="cl">Country</label><div role="combobox" aria-labelledby="cl" aria-expanded="false" tabindex="0">Select...</div></li>
    <li style="position:absolute;left:-9999px"><label for="hp">Leave this field blank</label><input id="hp" name="hp_website" tabindex="-1"></li>
    <li><div class="g-recaptcha" style="width:300px;height:80px"><input name="g-recaptcha-response" style="width:300px;height:40px"></div></li>
  </ul>
  <button type="submit">Submit application</button>
</form>`, `setTimeout(() => { const li = document.createElement("li"); li.className = "application-question"; li.innerHTML = '<label class="application-label" for="late">How did you hear about us?</label><input id="late" name="cards[src][field0]">'; document.querySelector("ul").appendChild(li); }, 600);`);

const ASHBY = page("Ashby-like", `
<form><div class="_fieldEntry_1">
  <label for="_systemfield_name">Name</label><input id="_systemfield_name" name="_systemfield_name" required></div>
  <div class="_fieldEntry_2"><label for="_systemfield_email">Email</label><input id="_systemfield_email" name="_systemfield_email" type="email" required></div>
  <div class="_fieldEntry_3"><label for="start">Earliest start date</label><input id="start" name="start" type="date"></div>
  <div class="_fieldEntry_4"><label for="s0">School</label><input id="s0" name="education[0][school]"></div>
  <div class="_fieldEntry_5"><label for="s1">School</label><input id="s1" name="education[1][school]"></div>
  <div class="_fieldEntry_6 _fileUpload"><label for="cv">Resume</label><input id="cv" type="file" name="resume"></div>
  <button type="submit">Submit Application</button></form>`, `fetch("/api/autosave", { method: "POST", body: "{}" }).catch(() => {});`);

const MULTISTEP = page("Workday-like step", `
<div><ol class="steps"><li aria-current="step">My Information</li><li>My Experience</li><li>Review</li></ol><p>Step 1 of 3</p></div>
<form id="application-form"><div class="field"><label for="fn">First Name</label><input id="fn" name="first_name"></div>
<div class="field"><label for="ln">Last Name</label><input id="ln" name="last_name"></div>
<button type="button">Save and Continue</button></form>`);

const GH_EMBED = page("Greenhouse embed", `
<form id="application-form"><div class="field"><label for="first_name">First Name</label><input id="first_name" name="job_application[first_name]"></div>
<div class="field"><label for="email">Email</label><input id="email" name="job_application[email]" type="email"></div>
<button type="submit">Submit Application</button></form>`);

const COMPANY = page("Company careers page", `<h1>Software Developer Intern</h1><iframe src="https://job-boards.greenhouse.io/embed/job_app?for=example&token=1" width="800" height="600" title="Application"></iframe>`);

// Live markup patterns found by the approved Stage 1 scan (2026-12-13), reproduced synthetically.
const LIVE_ASHBY = page("Ashby live pattern", `
<form id="autofill"><input type="hidden" name="token" value="x"></form>
<div class="ashby-application-form-container"><form>
  <div class="_fieldEntry_a"><label for="nm">Name</label><input id="nm" name="_systemfield_name" required></div>
  <div class="_fieldEntry_b"><label class="_label_q">Are you currently authorized to work for any employer in Canada?</label>
    <span><input type="radio" id="wa-y" name="wa" value="Yes" style="opacity:0;position:absolute"><label for="wa-y">Yes</label></span>
    <span><input type="radio" id="wa-n" name="wa" value="No" style="opacity:0;position:absolute"><label for="wa-n">No</label></span></div>
  <div class="_fieldEntry_c"><label class="_label_q">Will you be able to relocate?</label>
    <span><input type="radio" id="rl-y" name="rl" value="Yes" style="opacity:0;position:absolute"><label for="rl-y">Yes</label></span>
    <span><input type="radio" id="rl-n" name="rl" value="No" style="opacity:0;position:absolute"><label for="rl-n">No</label></span></div>
</form></div>`);

// Second round of live Ashby patterns (Stage 1 defects D7–D11), reproduced synthetically from markup structure only.
const LIVE_ASHBY_2 = page("Ashby live pattern 2", `
<style>._required_x::after{content:"*"} .opt input{opacity:0;position:absolute}</style>
<div class="ashby-application-form-container"><form>
  <div class="_fieldEntry_1 ashby-application-form-field-entry"><label class="_heading_x _required_x" for="ph">Phone</label><input id="ph" name="_systemfield_phone" type="tel">
    <div class="_phoneNumberConsentLegalText_x"><div>Check Yes or No to indicate your agreement to receive text messages about your application.</div>
      <div class="_consentRadioGroup_x"><label class="opt"><input type="radio" name="communicationConsent" value="yes">Yes</label><label class="opt"><input type="radio" name="communicationConsent" value="no">No</label></div></div></div>
  <fieldset class="_fieldEntry_2"><label class="_heading_x _required_x">Will you be able to relocate for the program?</label>
    <div class="opt"><label><input type="radio" name="q_reloc" value="Yes">Yes</label></div><div class="opt"><label><input type="radio" name="q_reloc" value="No">No</label></div></fieldset>
  <fieldset class="_fieldEntry_3"><label class="_heading_x">Have you worked here before?</label>
    <div class="opt"><label><input type="radio" name="q_prev" value="Yes">Yes</label></div><div class="opt"><label><input type="radio" name="q_prev" value="No">No</label></div></fieldset>
  <fieldset class="_fieldEntry_4"><label class="_heading_x _required_x">I authorize the company to contact me about other job opportunities.</label>
    <div class="opt"><label><input type="radio" name="q_auth" value="Yes">Yes</label></div><div class="opt"><label><input type="radio" name="q_auth" value="No">No</label></div></fieldset>
  <fieldset class="_fieldEntry_5"><label class="_heading_x _required_x">I certify the information provided in this application is true.</label>
    <div class="opt"><label><input type="checkbox" name="Yes" value="on">Yes</label></div></fieldset>
  <fieldset class="_fieldEntry_6"><label class="_heading_x _required_x">I understand that false statements may lead to dismissal.</label>
    <div class="opt"><label><input type="checkbox" name="Yes" value="on">Yes</label></div></fieldset>
  <div class="_fieldEntry_7 ashby-application-form-field-entry"><label class="_heading_x _required_x">Do you have a valid driver's licence?</label>
    <div class="_yesno_x"><button type="button">Yes</button><button type="button">No</button><input type="checkbox" name="q_lic" tabindex="-1" style="opacity:0;position:absolute"></div></div>
</form></div>`);

const LIVE_LEVER = page("Lever live pattern", `
<form id="application-form" action="/example/apply"><ul>
  <li class="application-question resume"><label><div class="application-label">Resume/CV</div><div class="application-field">
    <a class="postings-btn visible-resume-upload" style="display:inline-block;width:230px;height:40px">ATTACH RESUME/CV
      <input type="file" id="resume-upload-input" class="application-file-input invisible-resume-upload" name="resume" style="opacity:0;width:230px;height:40px"></a></div></label></li>
  <li class="application-question custom-question"><div class="application-label"><div class="text">Which year of studies are you currently in?</div></div>
    <div class="application-field full-width required-field"><ul>
      <li><label><input type="radio" name="cards[x][field0]" value="First">First</label></li>
      <li><label><input type="radio" name="cards[x][field0]" value="Second">Second</label></li></ul></div></li>
  <li class="application-question custom-question"><div class="application-label"><div class="text">What is the name of the school you are currently attending?</div></div>
    <div class="application-field full-width required-field"><textarea class="card-field-input" name="cards[y][field0]"></textarea></div></li>
</ul></form>`);

// Greenhouse react-select patterns (D11): read already-mounted options, backing <select>, and .select__single-value
// without operating the widget; dynamically loaded menus stay manual with 0 options.
const LIVE_GH_SELECT = page("Greenhouse react-select pattern", `
<form id="application-form">
  <div class="field"><div class="select__container">
    <label for="country_code">Country</label>
    <div class="select__control"><div class="select__value-container">
      <div class="select__single-value">Canada +1</div>
      <input id="country_code" role="combobox" aria-autocomplete="list" aria-expanded="false" value="">
    </div></div>
    <select style="display:none" name="country_code"><option value="">Select...</option><option value="CA">Canada +1</option><option value="US">United States +1</option></select>
  </div></div>
  <div class="field"><div class="select__container">
    <label for="q_reloc">Are you open to relocating? *</label>
    <div class="select__control"><div class="select__value-container">
      <input id="q_reloc" role="combobox" aria-autocomplete="list" aria-expanded="false" value="">
    </div></div>
    <div class="select__menu"><div role="listbox"><div role="option" data-value="yes">Yes</div><div role="option" data-value="no">No</div></div></div>
  </div></div>
  <div class="field"><div class="select__container">
    <label for="q_dyn">How did you hear about us? *</label>
    <div class="select__control"><div class="select__value-container">
      <input id="q_dyn" role="combobox" aria-autocomplete="list" aria-expanded="false" value="">
    </div></div>
  </div></div>
  <button type="submit">Submit Application</button>
</form>`);

// M20E access fixtures (synthetic markup patterns of sign-in, registration, verification and challenge pages).
const AUTH_SIGNIN = page("Sign in", `<h1>Sign In</h1><form><label for="u">Email Address</label><input id="u" type="email" autocomplete="username"><label for="p">Password</label><input id="p" type="password" autocomplete="current-password"><button type="submit">Sign In</button><a href="#">Forgot your password?</a></form>`);
const AUTH_REGISTER = page("Create account", `<h2>Create Account</h2><form><label for="e">Email Address</label><input id="e" type="email" autocomplete="username"><label for="p1">Password</label><input id="p1" type="password" autocomplete="new-password"><label for="p2">Verify New Password</label><input id="p2" type="password" autocomplete="new-password"><button type="submit">Create Account</button></form>`);
const AUTH_VERIFY = page("Verify", `<h2>Check your email</h2><p>We have sent you a 6-digit verification code.</p><form><label for="c">Verification code</label><input id="c" autocomplete="one-time-code" inputmode="numeric"><button type="submit">Verify</button></form>`);
const AUTH_CAPTCHA = page("Check", `<h1>Security check</h1><div class="h-captcha" style="width:300px;height:80px">challenge</div>`);

const SITES: Record<string, string> = {
  "https://jobs.ashbyhq.com/live/uuid/application": LIVE_ASHBY,
  "https://jobs.lever.co/live/abc/apply": LIVE_LEVER,
  "https://jobs.ashbyhq.com/live2/uuid/application": LIVE_ASHBY_2,
  "https://job-boards.greenhouse.io/live-select/jobs/1": LIVE_GH_SELECT,
  "https://acme.wd3.myworkdayjobs.com/en-US/careers/login": AUTH_SIGNIN,
  "https://acme.wd3.myworkdayjobs.com/en-US/careers/register": AUTH_REGISTER,
  "https://acme.wd3.myworkdayjobs.com/en-US/careers/verify": AUTH_VERIFY,
  "https://acme.wd3.myworkdayjobs.com/en-US/careers/check": AUTH_CAPTCHA,
  "https://jobs.lever.co/example/abc/apply": LEVER,
  "https://jobs.ashbyhq.com/example/uuid/application": ASHBY,
  "https://job-boards.greenhouse.io/example/jobs/1": MULTISTEP,
  "https://job-boards.greenhouse.io/embed/job_app?for=example&token=1": GH_EMBED,
  "https://careers.example.com/jobs/1": COMPANY,
};

let bundle = "";
test.beforeAll(async () => { bundle = await bundleInspector(); });

/** Offline: fixtures by URL, everything else refused. Counts write requests that reach the "site" (must stay 0). */
async function offline(p: Page) {
  const reached = { writes: 0 };
  await p.route("**/*", (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") { reached.writes++; return route.fulfill({ status: 204 }); }
    const body = SITES[req.url()];
    return body ? route.fulfill({ status: 200, contentType: "text/html", body }) : route.fulfill({ status: 404, body: "" });
  });
  return reached;
}

test("Lever-like: fields, required/optional, unsupported controls, exclusions, late question, sensitive left alone", async ({ page: p }) => {
  const reached = await offline(p);
  const r = await scanPage(p, "https://jobs.lever.co/example/abc/apply", bundle, { settleMs: 1200 });
  expect(r.ok).toBe(true);
  const top = r.frames.find((f) => f.frame === "top")!;
  expect(top.provider).toBe("lever");
  const labels = top.fields.map((f) => f.label);
  expect(labels).toEqual(expect.arrayContaining(["Full name *", "Email *", "Phone", "LinkedIn URL", "How did you hear about us?"]));
  expect(labels.some((l) => /leave this field blank/i.test(l))).toBe(false);
  expect(top.structure.excluded.honeypot ?? 0).toBeGreaterThanOrEqual(1);
  expect(top.structure.excluded.captcha ?? 0).toBeGreaterThanOrEqual(1);
  expect(top.structure.required).toBe(3);
  expect(top.structure.fileInputs).toBe(1);
  expect(top.structure.unsupported.map((u) => u.control).sort()).toEqual(["checkbox_group", "combobox"]);
  expect(top.structure.multiStep.likely).toBe(false);
  expect(top.structure.submitControls).toBe(1);
  const byLabel = (re: RegExp) => top.plan.items.find((i) => re.test(top.fields.find((f) => f.id === i.fieldId)!.label))!;
  expect(byLabel(/^Email/).kind).toBe("fill");
  expect(byLabel(/sponsorship/).kind).toBe("sensitive");
  expect(byLabel(/^Resume/).kind).toBe("document");
  expect(reached.writes).toBe(0);
});

test("Ashby-like: date picker and repeated entry reported; autosave POST is blocked before it reaches the site", async ({ page: p }) => {
  const reached = await offline(p);
  const r = await scanPage(p, "https://jobs.ashbyhq.com/example/uuid/application", bundle, { settleMs: 300 });
  const top = r.frames.find((f) => f.frame === "top")!;
  expect(top.provider).toBe("ashby");
  expect(top.structure.unsupported.map((u) => u.reason)).toEqual(expect.arrayContaining([expect.stringMatching(/Date pickers/), expect.stringMatching(/Entry 2 of a repeated section/)]));
  expect(r.blockedRequests).toBeGreaterThanOrEqual(1);
  expect(reached.writes).toBe(0);
});

test("multi-step form is recognised from the step text, indicator and Save and Continue button", async ({ page: p }) => {
  await offline(p);
  const r = await scanPage(p, "https://job-boards.greenhouse.io/example/jobs/1", bundle);
  const st = r.frames.find((f) => f.frame === "top")!.structure;
  expect(st.multiStep.likely).toBe(true);
  expect(st.multiStep.signals).toEqual(expect.arrayContaining(["button: Save and Continue", "text: Step 1 of 3"]));
});

test("form embedded in an iframe on a company site: reported as not fillable by the top-frame extension", async ({ page: p }) => {
  await offline(p);
  const r = await scanPage(p, "https://careers.example.com/jobs/1", bundle);
  const top = r.frames.find((f) => f.frame === "top")!;
  expect(top.provider).toBeNull();
  expect(top.fields).toHaveLength(0);
  expect(top.structure.frames).toEqual({ embedded: 1, sources: ["job-boards.greenhouse.io"] });
  const child = r.frames.find((f) => f.frame === "child")!;
  expect(child.provider).toBe("greenhouse");
  expect(child.fields.map((f) => f.label)).toEqual(["First Name", "Email"]);
});

test("approval hash ignores order and duplicates, and changes with the list", () => {
  const a = approvalHash(["https://jobs.lever.co/a/1", "https://jobs.ashbyhq.com/b/2"]);
  expect(approvalHash(["https://jobs.ashbyhq.com/b/2", "https://jobs.lever.co/a/1", "https://jobs.lever.co/a/1"])).toBe(a);
  expect(approvalHash(["https://jobs.lever.co/a/1"])).not.toBe(a);
});

test("read-only exception: only Ashby's two named GraphQL queries pass; mutations, other operations and hosts stay blocked", () => {
  const w = (over: Partial<BlockedWrite>): BlockedWrite => ({ method: "POST", host: "jobs.ashbyhq.com", path: "/api/non-user-graphql", operation: "ApiJobPosting", kind: "query", ...over });
  expect(allowedReadOnlyPost(w({}))).toBe(true);
  expect(allowedReadOnlyPost(w({ operation: "ApiOrganizationFromHostedJobsPageName" }))).toBe(true);
  expect(allowedReadOnlyPost(w({ kind: "mutation" }))).toBe(false);
  expect(allowedReadOnlyPost(w({ operation: "ApiSubmitSingleApplicationFormAction" }))).toBe(false);
  expect(allowedReadOnlyPost(w({ operation: null }))).toBe(false);
  expect(allowedReadOnlyPost(w({ host: "evil.example" }))).toBe(false);
  expect(allowedReadOnlyPost(w({ path: "/api/upload" }))).toBe(false);
  expect(allowedReadOnlyPost(w({ method: "PUT" }))).toBe(false);
  expect(graphqlOperation(JSON.stringify({ operationName: "X", query: "mutation X { a }" })).kind).toBe("mutation");
  expect(graphqlOperation(JSON.stringify({ operationName: "Y", query: "query Y { a }" }))).toEqual({ operation: "Y", kind: "query" });
  expect(graphqlOperation("not json").kind).toBe("other");
});

test("live Ashby pattern: the application form is chosen over an earlier hidden-only form; styled radios are scanned, sensitive ones left to the owner", async ({ page: p }) => {
  await offline(p);
  const r = await scanPage(p, "https://jobs.ashbyhq.com/live/uuid/application", bundle, { settleMs: 100 });
  const top = r.frames.find((f) => f.frame === "top")!;
  const labels = top.fields.map((f) => f.label);
  expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/^Name/), expect.stringMatching(/authorized to work/), expect.stringMatching(/relocate/)]));
  const auth = top.fields.find((f) => /authorized to work/.test(f.label))!;
  expect(top.plan.items.find((i) => i.fieldId === auth.id)!.kind).toBe("sensitive");
});

test("live Lever pattern: hidden résumé input inside a visible button is an upload; custom questions carry their question text", async ({ page: p }) => {
  await offline(p);
  const r = await scanPage(p, "https://jobs.lever.co/live/abc/apply", bundle, { settleMs: 100 });
  const top = r.frames.find((f) => f.frame === "top")!;
  const plan = (re: RegExp) => top.plan.items.find((i) => re.test(top.fields.find((f) => f.id === i.fieldId)!.label))!;
  expect(top.fields.some((f) => f.control === "file")).toBe(true);
  expect(top.plan.items.some((i) => i.kind === "document")).toBe(true);
  expect(plan(/year of studies/).kind).toBe("abstain");
  expect(plan(/name of the school/).intent).toBe("education.school");
});

test("live Ashby pattern 2 (D7–D11): CSS-marked required, nested consent keeps its own question, same-name checkboxes stay separate, Yes/No buttons reported, nothing sensitive planned", async ({ page: p }) => {
  await offline(p);
  const r = await scanPage(p, "https://jobs.ashbyhq.com/live2/uuid/application", bundle, { settleMs: 100 });
  const top = r.frames.find((f) => f.frame === "top")!;
  const field = (re: RegExp) => { const f = top.fields.filter((x) => re.test(x.label)); expect(f, String(re)).toHaveLength(1); return f[0]; };
  const plan = (re: RegExp) => top.plan.items.find((i) => i.fieldId === field(re).id)!;
  // D7: required comes from the heading's required class / CSS "*", not from text.
  expect(field(/relocate/).required).toBe(true);
  expect(field(/worked here before/).required).toBe(false);
  // D8: the SMS consent radios carry their own question, not the enclosing "Phone" heading.
  const consent = field(/agreement to receive text messages/);
  expect(consent.control).toBe("radio_group");
  expect(consent.required).toBe(false);
  expect(plan(/agreement to receive text messages/).kind).toBe("sensitive");
  expect(top.fields.filter((f) => f.control === "radio_group" && /^Phone$/.test(f.label))).toHaveLength(0);
  // D9: two attestations sharing name="Yes" are two single checkboxes, each with its own question.
  const certify = field(/I certify/), understand = field(/false statements/);
  expect([certify.control, understand.control]).toEqual(["checkbox", "checkbox"]);
  expect(certify.required && understand.required).toBe(true);
  expect(plan(/I certify/).kind).toBe("sensitive");
  expect(plan(/false statements/).kind).toBe("sensitive");
  // D10: "I authorize ... contact me about other job opportunities" is consent, left to the owner.
  expect(plan(/I authorize/).kind).toBe("sensitive");
  // D11: a Yes/No button pair is a custom control: reported as unsupported, never planned as a fill.
  const lic = field(/driver's licence/);
  expect(lic.control).toBe("custom");
  expect(lic.options.map((o) => o.label)).toEqual(["Yes", "No"]);
  expect(plan(/driver's licence/).kind).toBe("manual");
  expect(top.structure.unsupported.some((u) => u.fieldId === lic.id)).toBe(true);
  expect(top.plan.items.filter((i) => i.kind === "fill").map((i) => top.fields.find((f) => f.id === i.fieldId)!.label)).not.toEqual(
    expect.arrayContaining([expect.stringMatching(/consent|certify|authorize|false statements|relocate|licence/i)]));
});

test("M20E: sign-in, registration, verification and CAPTCHA pages are labelled (never filled); a real form is form_ready", async ({ page: p }) => {
  await offline(p);
  const label = async (url: string) => (await scanPage(p, url, bundle, { settleMs: 100 })).frames.find((f) => f.frame === "top")!;
  const base = "https://acme.wd3.myworkdayjobs.com/en-US/careers";
  const signin = await label(`${base}/login`);
  expect(signin.structure.access?.state).toBe("authentication_required");
  expect(signin.fields).toHaveLength(0); // auth fields are excluded, never planned
  expect((await label(`${base}/register`)).structure.access?.state).toBe("registration_required");
  const verify = await label(`${base}/verify`);
  expect(verify.structure.access?.state).toBe("verification_required");
  expect(verify.plan.items.filter((i) => i.kind === "fill")).toHaveLength(0);
  expect((await label(`${base}/check`)).structure.access?.state).toBe("human_intervention_required");
  expect((await label("https://jobs.lever.co/live/abc/apply")).structure.access?.state).toBe("form_ready");
});

test("D11: Greenhouse react-select reads mounted options, backing select and single-value without opening the widget", async ({ page: p }) => {
  await offline(p);
  const r = await scanPage(p, "https://job-boards.greenhouse.io/live-select/jobs/1", bundle, { settleMs: 100 });
  const top = r.frames.find((f) => f.frame === "top")!;
  const country = top.fields.find((f) => f.label === "Country")!;
  expect(country.control).toBe("combobox");
  expect(country.hasValue).toBe(true);
  expect(country.currentValue).toBeNull(); // Stage 1 redacts values for privacy
  expect(country.options.map((o) => o.label)).toEqual(["Canada +1", "United States +1"]);
  const reloc = top.fields.find((f) => /relocating/i.test(f.label))!;
  expect(reloc.hasValue).toBe(false);
  expect(reloc.options.map((o) => o.label)).toEqual(["Yes", "No"]);
  expect(reloc.required).toBe(true);
  const dyn = top.fields.find((f) => /hear about us/i.test(f.label))!;
  expect(dyn.options).toEqual([]);
  expect(top.structure.unsupported.some((u) => u.fieldId === dyn.id)).toBe(true);
});
