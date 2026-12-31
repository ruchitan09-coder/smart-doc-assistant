"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-fetches the page's server data every few seconds while something is
 * still being processed, so statuses move from Uploading/Processing to
 * Ready/Failed without the user having to reload. Renders nothing, and stops
 * on its own once `active` becomes false.
 */
export function ProcessingWatcher({ active, intervalMs = 4000 }: { active: boolean; intervalMs?: number }) {
  const router = useRouter();

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs, router]);

  return null;
}
