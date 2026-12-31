import { notFound, redirect } from "next/navigation";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { prisma } from "@/lib/prisma";
import { Navbar } from "@/components/navbar";
import { DocumentChatWrapper } from "@/components/document-chat-wrapper";
import { DocumentPreview } from "@/components/document-preview";
import { fileTypeIcon, statusPillClass } from "@/lib/ui-helpers";
import { ProcessingWatcher } from "@/components/processing-watcher";
import { DocClassBadge } from "@/components/doc-class-badge";
import { isImageType } from "@/lib/doc-profile";
import type { ChatDocProfile } from "@/components/chat-panel";
import { RetryProcessingButton } from "@/components/retry-processing-button";

export const dynamic = "force-dynamic";

export default async function DocumentViewerPage({ params }: { params: { id: string } }) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/sign-in");

  const document = await prisma.document.findUnique({ where: { id: params.id } });
  if (!document || document.ownerId !== user.id) notFound();

  const readyDocuments = await prisma.document.findMany({
    where: { ownerId: user.id, processingStatus: "READY" },
    select: {
      id: true,
      fileName: true,
      fileType: true,
      pageCount: true,
      modelPredictions: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { predictedClass: true, confidence: true },
      },
    },
    orderBy: { fileName: "asc" },
  });

  // What the chatbot is told about each document (name, length, predicted type).
  const allDocuments: ChatDocProfile[] = readyDocuments.map((d) => ({
    id: d.id,
    fileName: d.fileName,
    fileType: d.fileType,
    pageCount: d.pageCount,
    docClass: d.modelPredictions[0]?.predictedClass ?? null,
    confidence: d.modelPredictions[0]?.confidence ?? null,
  }));
  const currentProfile = allDocuments.find((d) => d.id === document.id) ?? null;

  // Signed URL so the (private) file can be previewed in the browser without
  // making the storage bucket public.
  const admin = createAdminClient();
  const { data: signedUrlData } = await admin.storage
    .from(process.env.SUPABASE_STORAGE_BUCKET ?? "documents")
    .createSignedUrl(document.storagePath, 60 * 60); // 1 hour

  const stillWorking =
    document.processingStatus === "UPLOADING" || document.processingStatus === "PROCESSING";

  return (
    <div className="h-screen flex flex-col">
      <ProcessingWatcher active={stillWorking} />
      <Navbar userEmail={user.email} />
      <div className="flex-1 grid md:grid-cols-2 min-h-0">
        {/* Left: document viewer */}
        <div className="border-r border-gray-200 dark:border-gray-800 flex flex-col min-h-0">
          <div className="p-3 border-b border-gray-200 dark:border-gray-800 flex items-center justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-lg shrink-0">{fileTypeIcon(document.fileType)}</span>
              <div className="min-w-0">
                <p className="font-medium truncate">{document.fileName}</p>
                <p className="text-xs text-gray-500">
                  {document.fileType.toUpperCase()}
                  {isImageType(document.fileType) ? " image" : ""}
                  {document.pageCount ? ` · ${document.pageCount} pages` : ""}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <DocClassBadge
                docClass={currentProfile?.docClass ?? null}
                confidence={currentProfile?.confidence ?? null}
              />
              <span className={statusPillClass(document.processingStatus)}>{document.processingStatus}</span>
            </div>
          </div>
          <div className="flex-1 min-h-0">
            {document.processingStatus === "FAILED" && (
              <div className="p-6 text-sm space-y-3">
                <p className="text-red-600">
                  Processing failed: {document.errorMessage ?? "Unknown error"}
                </p>
                <RetryProcessingButton documentId={document.id} />
              </div>
            )}
            {document.processingStatus !== "FAILED" && signedUrlData?.signedUrl && (
              <DocumentPreview
                fileType={document.fileType}
                fileName={document.fileName}
                signedUrl={signedUrlData.signedUrl}
              />
            )}
          </div>
        </div>

        {/* Right: AI chat */}
        <div className="min-h-0">
          {document.processingStatus === "READY" ? (
            <DocumentChatWrapper currentDocId={document.id} allDocuments={allDocuments} />
          ) : (
            <div className="p-6 text-sm text-gray-500 space-y-3">
              <p>
                This {isImageType(document.fileType) ? "image" : "document"} is still{" "}
                {document.processingStatus.toLowerCase()} — chat will be
                available once it's ready. This page updates by itself.
              </p>
              <RetryProcessingButton documentId={document.id} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
