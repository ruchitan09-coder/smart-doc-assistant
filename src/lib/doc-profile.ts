// What the chatbot "knows" about a document before it reads a single
// passage: its name, format, length, and the document type predicted by the
// classifier (the custom-trained model -- the Python/FastAPI service when
// MODEL_API_URL is set, otherwise the built-in classifier).
//
// The type is used in two places, which is how the classifier actually
// contributes to the product instead of being a separate demo page:
//   1. the chat's system prompt, so the assistant frames its answers for the
//      kind of document it is looking at, and
//   2. the starter questions shown when a chat opens.

import { CLASS_LABELS, isDocumentClass, type DocumentClass } from "./classifier/labels";

export interface DocumentProfile {
  fileName: string;
  fileType: string;
  pageCount: number | null;
  docClass: string | null;
  confidence: number | null;
}

/**
 * Below this the prediction is too weak to tell the chatbot about. The
 * baseline model trained on the small bundled dataset gives low confidences
 * (often 0.2-0.4 even when right), so this is deliberately modest, and the
 * prompt always calls the type a "guess".
 */
export const MIN_CLASS_CONFIDENCE = 0.2;

const IMAGE_TYPES = new Set(["png", "jpg", "jpeg"]);

/** PNG/JPG uploads. Their text comes from OCR, and the assistant never sees the picture itself. */
export function isImageType(fileType: string): boolean {
  return IMAGE_TYPES.has(fileType.toLowerCase());
}

export type FileNoun = "document" | "image" | "file";

/**
 * What to call the selected files in the interface: "image" when every one is
 * an image, "document" when none is, and the neutral "file" for a mix.
 */
export function fileNoun(files: Array<{ fileType: string }>): FileNoun {
  if (files.length === 0) return "document";
  const images = files.filter((f) => isImageType(f.fileType)).length;
  if (images === files.length) return "image";
  return images === 0 ? "document" : "file";
}

export function classLabel(docClass: string | null): string | null {
  if (!docClass || !isDocumentClass(docClass)) return null;
  return CLASS_LABELS[docClass];
}

export function usableClass(profile: Pick<DocumentProfile, "docClass" | "confidence">): DocumentClass | null {
  if (!profile.docClass || !isDocumentClass(profile.docClass)) return null;
  if (profile.confidence === null || profile.confidence < MIN_CLASS_CONFIDENCE) return null;
  return profile.docClass;
}

/** One line per document for the system prompt. */
export function profileLine(profile: DocumentProfile): string {
  const parts = isImageType(profile.fileType)
    ? [`${profile.fileType.toUpperCase()} image -- the text in it was read with OCR, so it may contain recognition mistakes`]
    : [profile.fileType.toUpperCase()];
  if (profile.pageCount) parts.push(`${profile.pageCount} page${profile.pageCount === 1 ? "" : "s"}`);
  const cls = usableClass(profile);
  if (cls) parts.push(`automatically classified as: ${CLASS_LABELS[cls]} (a guess, may be wrong)`);
  return `- ${profile.fileName} (${parts.join(", ")})`;
}

const GENERIC_STARTERS = [
  "Summarize this document",
  "What are the key points?",
  "What is this document about?",
  "Explain this in simple language",
];

const STARTERS_BY_CLASS: Record<DocumentClass, string[]> = {
  invoice: ["What is the total amount due?", "Who is the invoice from and to?", "What are the payment terms and due date?", "List the line items"],
  receipt: ["What was purchased and for how much?", "What is the date and the total?", "Which payment method was used?"],
  contract: ["Summarize the key terms of this agreement", "Who are the parties involved?", "What are the termination and payment clauses?", "What are the obligations of each side?"],
  legal_document: ["Summarize this legal document", "Who are the parties involved?", "What are the key dates and deadlines?", "What is being requested or ordered?"],
  research_paper: ["Summarize the abstract and main contribution", "What methodology was used?", "What were the main results?", "What are the limitations and future work?"],
  report: ["Give me an executive summary", "What are the main findings?", "What are the conclusions and recommendations?", "What methods or data were used?"],
  resume: ["Summarize this candidate's profile", "What skills are listed?", "What work experience does this person have?", "What education and certifications are listed?"],
  assignment: ["What is this assignment asking me to do?", "What are the deadlines and requirements?", "How will it be graded?", "Break the task down into steps"],
  policy: ["Summarize this policy", "Who does this policy apply to?", "What are the key rules and requirements?", "What happens if the policy is not followed?"],
  business_document: ["Summarize this document", "What decisions or action items are mentioned?", "Who is involved and what are their roles?", "What are the key dates or figures?"],
};

const IMAGE_STARTERS = [
  "What text is in this image?",
  "Summarize the text in this image",
  "List any numbers, names or dates in it",
  "Explain what this says in simple language",
];

/** Ideas for what to ask, tailored to the document type when known (and to images). */
export function starterPrompts(
  profile: (Pick<DocumentProfile, "docClass" | "confidence"> & { fileType?: string }) | null
): string[] {
  const cls = profile ? usableClass(profile) : null;
  if (cls) return STARTERS_BY_CLASS[cls];
  return profile?.fileType && isImageType(profile.fileType) ? IMAGE_STARTERS : GENERIC_STARTERS;
}
