"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "./ui/button";

/**
 * Starts (or restarts) processing for a document that failed or looks stuck.
 * The server decides whether that is allowed: a document that another run is
 * actively processing is left alone (409), and one stuck for over 5 minutes
 * is taken over.
 */
export function RetryProcessingButton({ documentId }: { documentId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function retry() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/documents/${documentId}/process`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setMessage("Still being processed. If nothing changes in a few minutes, try again.");
      } else if (!res.ok) {
        setMessage(body.error ?? "Processing failed.");
      }
    } catch {
      setMessage("Network error — please try again.");
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  return (
    <div className="space-y-2">
      <Button variant="secondary" onClick={retry} disabled={busy}>
        {busy ? "Processing…" : "Retry processing"}
      </Button>
      {message && <p className="text-xs text-gray-500">{message}</p>}
    </div>
  );
}
