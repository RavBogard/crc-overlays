"use client";

import { useCallback, useEffect, useState } from "react";

/* Working notes on a graphic, shared by the Live page and the Library editor. The key is the
   page's access key ("session" for a signed-in member). */

export type GraphicNotes = Record<string, string>;
const NOTE_MAX_LENGTH = 2000;

export function useGraphicNotes(key: string) {
  const [notes, setNotes] = useState<GraphicNotes>({});
  const [error, setError] = useState("");
  const headers = useCallback((json: boolean): Record<string, string> => ({ ...(key && key !== "session" ? { Authorization: `Bearer ${key}` } : {}), ...(json ? { "Content-Type": "application/json" } : {}) }), [key]);

  useEffect(() => {
    if (!key) return;
    let active = true;
    void fetch("/api/graphic-notes", { cache: "no-store", headers: headers(false) })
      .then(async (response) => { const body = await response.json().catch(() => ({})) as { notes?: GraphicNotes; error?: string }; if (!response.ok) throw new Error(body.error || "Notes could not be loaded."); return body.notes || {}; })
      .then((next) => { if (active) { setNotes(next); setError(""); } }, (cause) => { if (active) setError(cause instanceof Error ? cause.message : "Notes could not be loaded."); });
    return () => { active = false; };
  }, [key, headers]);

  const save = useCallback(async (graphicId: string, note: string) => {
    const response = await fetch("/api/graphic-notes", { method: "POST", cache: "no-store", headers: headers(true), body: JSON.stringify({ graphicId, note }) });
    const body = await response.json().catch(() => ({})) as { notes?: GraphicNotes; error?: string };
    if (!response.ok) throw new Error(body.error || `The note could not be saved (${response.status}).`);
    setNotes(body.notes || {});
  }, [headers]);

  return { notes, error, save };
}

/** A note on one graphic: read as text, with Edit to change it. Saves on Save; Escape cancels. */
export function GraphicNote({ graphicId, note, save, className }: { graphicId: string; note: string; save: (graphicId: string, note: string) => Promise<void>; className?: string }) {
  const [editing, setEditing] = useState<{ graphicId: string; draft: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Moving to another graphic leaves an unfinished edit behind rather than saving it there.
  const draft = editing && editing.graphicId === graphicId ? editing.draft : null;

  const commit = async () => {
    if (draft === null) return;
    setBusy(true); setError("");
    try { await save(graphicId, draft); setEditing(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The note could not be saved."); }
    finally { setBusy(false); }
  };

  return <section className={`graphic-note${className ? ` ${className}` : ""}`} aria-label="Note">
    <div className="graphic-note-head">
      <strong>Note</strong>
      {draft === null && <button type="button" className="graphic-note-edit" onClick={() => { setError(""); setEditing({ graphicId, draft: note }); }}>{note ? "Edit" : "Add note"}</button>}
    </div>
    {draft === null
      ? note ? <p className="graphic-note-text">{note}</p> : <p className="graphic-note-empty">No note. Add one to remember what to change.</p>
      : <>
        <textarea aria-label="Note" value={draft} maxLength={NOTE_MAX_LENGTH} rows={3} autoFocus placeholder="What to change, or anything to remember about this graphic"
          onChange={(event) => setEditing({ graphicId, draft: event.target.value })}
          onKeyDown={(event) => { event.stopPropagation(); if (event.key === "Escape") setEditing(null); if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void commit(); }} />
        <div className="graphic-note-actions">
          <button type="button" onClick={() => setEditing(null)} disabled={busy}>Cancel</button>
          <button type="button" className="graphic-note-save" onClick={() => void commit()} disabled={busy}>{busy ? "Saving…" : "Save note"}</button>
        </div>
      </>}
    {error && <p className="graphic-note-error" role="alert">{error}</p>}
  </section>;
}
