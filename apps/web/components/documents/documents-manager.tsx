"use client";

import { useRef, useState, useTransition } from "react";
import { deleteDocumentAction, saveDraftAction, uploadDocumentAction } from "@/app/documents/actions";
import type { DocumentView } from "@/lib/documents/service";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";

type Associations = Awaited<ReturnType<typeof import("@/lib/documents/load").loadDocuments>>["associations"];

function UploadForm({ document, associations }: { document?: DocumentView; associations?: Associations }) {
  const [pending, start] = useTransition();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form ref={formRef} className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      start(async () => {
        const result = await uploadDocumentAction(data);
        if (result.ok) formRef.current?.reset();
        setNotice({ ok: result.ok, text: result.ok ? `Version ${result.value.version} uploaded.` : result.message });
      });
    }}>
      <fieldset disabled={pending} className="contents">
        {document ? <>
          <input type="hidden" name="documentId" value={document.id} />
          <input type="hidden" name="kind" value={document.kind} />
        </> : <>
          <label className="grid gap-1 text-sm">Document title<Input name="title" required maxLength={200} /></label>
          <label className="grid gap-1 text-sm">Document type<NativeSelect name="kind">
            <option value="resume">Resume</option><option value="cover_letter">Cover letter</option><option value="other">Other</option>
          </NativeSelect></label>
        </>}
        {associations?.jobs.length ? <label className="grid gap-1 text-sm">Job (optional)<NativeSelect name="jobId">
          <option value="">None</option>{associations.jobs.map((job) => <option key={job.id} value={job.id}>{job.title} · {job.company}</option>)}
        </NativeSelect></label> : null}
        {associations?.applications.length ? <label className="grid gap-1 text-sm">Application (optional)<NativeSelect name="applicationId">
          <option value="">None</option>{associations.applications.map((application) => <option key={application.id} value={application.id}>{application.job.title} · {application.job.company}</option>)}
        </NativeSelect></label> : null}
        <label className="grid basis-full gap-1 text-sm">Version notes (optional)<Textarea name="notes" maxLength={10_000} /></label>
        <label className="grid gap-1 text-sm">File<Input name="file" type="file" accept=".pdf,.docx,.txt,.md" required /></label>
        <label className="grid gap-1 text-sm">Version status<NativeSelect name="status">
          <option value="saved">Saved</option><option value="draft">Draft</option>
        </NativeSelect></label>
        <Button type="submit">{document ? "Upload version" : "Upload document"}</Button>
      </fieldset>
      {notice ? <p className="basis-full text-sm" role={notice.ok ? "status" : "alert"}>{notice.text}</p> : null}
    </form>
  );
}

export function DocumentsManager({ documents, associations, saving }: { documents: DocumentView[]; associations: Associations; saving: boolean }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      {saving ? <Card><CardContent><UploadForm associations={associations} /></CardContent></Card> : null}
      {error ? <p role="alert">{error}</p> : null}
      {documents.length === 0 ? <p>No career documents yet.</p> : null}
      {documents.map((document) => <Card key={document.id}>
        <CardHeader><CardTitle><h2>{document.title}</h2></CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <ul className="divide-y rounded-md border">
            {document.versions.map((version) => <li key={version.id} className="flex flex-wrap items-center gap-3 p-3">
              <a className="underline underline-offset-4" href={`/documents/${version.id}/download`}>Version {version.version} · {version.originalFilename}</a>
              <span className="text-sm text-muted-foreground">{version.status}</span>
              {version.notes ? <p className="basis-full whitespace-pre-wrap text-sm text-muted-foreground">{version.notes}</p> : null}
              {saving && version.status === "draft" ? <Button size="sm" variant="outline" disabled={pending} onClick={() => start(async () => {
                const result = await saveDraftAction(version.id);
                setError(result.ok ? "" : result.message);
              })}>Save draft</Button> : null}
            </li>)}
          </ul>
          {saving ? <>
            <UploadForm document={document} />
            {deleteId === document.id ? <div className="flex flex-wrap gap-2">
              <Button variant="destructive" disabled={pending} onClick={() => start(async () => {
                const result = await deleteDocumentAction(document.id);
                if (result.ok) setDeleteId(null);
                setError(result.ok ? "" : result.message);
              })}>Delete document and all versions</Button>
              <Button variant="outline" onClick={() => setDeleteId(null)}>Cancel</Button>
            </div> : <Button variant="outline" onClick={() => setDeleteId(document.id)}>Delete document</Button>}
          </> : null}
        </CardContent>
      </Card>)}
    </div>
  );
}
