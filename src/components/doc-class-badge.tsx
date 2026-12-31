import { classLabel, usableClass } from "@/lib/doc-profile";

/**
 * Shows the document type predicted by the classifier (the custom-trained
 * model: FastAPI + DistilBERT when MODEL_API_URL is set, otherwise the
 * built-in classifier). Renders nothing when there is no usable prediction.
 */
export function DocClassBadge({
  docClass,
  confidence,
}: {
  docClass: string | null;
  confidence: number | null;
}) {
  const cls = usableClass({ docClass, confidence });
  if (!cls) return null;
  return (
    <span
      title={`Predicted document type (${Math.round((confidence ?? 0) * 100)}% confidence)`}
      className="inline-flex items-center rounded-full bg-brand-50 text-brand-700 dark:bg-gray-800 dark:text-gray-200 px-2 py-0.5 text-xs font-medium"
    >
      {classLabel(cls)}
    </span>
  );
}
