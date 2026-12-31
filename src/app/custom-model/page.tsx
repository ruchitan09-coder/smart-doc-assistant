import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { prisma } from "@/lib/prisma";
import { Navbar } from "@/components/navbar";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/page-header";
import { CustomModelClient } from "@/components/custom-model-client";
import { DOCUMENT_CLASSES, CLASS_LABELS, LOCAL_MODEL_VERSION } from "@/lib/classifier";
import { getRemoteHealth, describeModelKind } from "@/lib/classifier/remote";

export const dynamic = "force-dynamic";

export default async function CustomModelPage() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/sign-in");

  const [health, readyDocuments, predictions] = await Promise.all([
    getRemoteHealth(),
    prisma.document.findMany({
      where: { ownerId: user.id, processingStatus: "READY" },
      select: { id: true, fileName: true },
      orderBy: { fileName: "asc" },
    }),
    prisma.modelPrediction.findMany({
      where: { document: { ownerId: user.id } },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: { document: { select: { id: true, fileName: true, fileType: true } } },
    }),
  ]);

  // What is really classifying documents right now: the Python service when it
  // is configured AND answering, otherwise the built-in classifier (the app
  // falls back to it automatically if the service is down).
  const remoteActive = health.configured && health.online;
  const activeModel = remoteActive
    ? `Python service · ${describeModelKind(health.modelKind)}`
    : health.configured
      ? "Built-in (Python service offline)"
      : "Built-in (in-app)";
  const activeVersion = remoteActive ? health.modelVersion ?? "unknown" : LOCAL_MODEL_VERSION;

  return (
    <div>
      <Navbar userEmail={user.email} />
      <div className="max-w-5xl mx-auto px-6 py-10 space-y-8">
        <PageHeader
          icon="🧠"
          title="Custom-Trained Model"
          subtitle="Document classification powered by a custom-trained AI model, with confidence scores and version tracking."
        />

        <div className="grid sm:grid-cols-3 gap-4">
          <Card className="p-5">
            <p className="text-sm text-gray-500">Active model</p>
            <p className="text-lg font-semibold mt-1 text-brand-500">
              {activeModel}
            </p>
          </Card>
          <Card className="p-5">
            <p className="text-sm text-gray-500">Model version</p>
            <p className="text-lg font-semibold mt-1 text-brand-500">
              {activeVersion}
            </p>
          </Card>
          <Card className="p-5">
            <p className="text-sm text-gray-500">Categories</p>
            <p className="text-lg font-semibold mt-1 text-brand-500">{DOCUMENT_CLASSES.length}</p>
          </Card>
        </div>

        <Card className="p-6">
          <h2 className="font-semibold mb-1">Classes</h2>
          <p className="text-sm text-gray-500 mb-3">
            Every document is classified into one of the following categories.
          </p>
          <div className="flex flex-wrap gap-2">
            {DOCUMENT_CLASSES.map((c) => (
              <span
                key={c}
                className="text-xs rounded-full border border-gray-200 dark:border-gray-700 px-3 py-1"
              >
                {CLASS_LABELS[c]}
              </span>
            ))}
          </div>
          <p className="text-xs text-gray-400 mt-4">
            {remoteActive
              ? "Predictions are served by the Python inference service in ml/ (FastAPI), which loads the model you trained there. The result decides the document type badge and the starter questions in chat."
              : health.configured
                ? "MODEL_API_URL is set but the Python service did not answer, so documents are being classified by the built-in classifier. Start it with `npm run ml:serve` (see ml/README.md)."
                : "Running on the built-in TF-IDF + logistic regression classifier (trains in-process, no external service). To use the trained Python model in ml/ instead, start the service and set MODEL_API_URL — see ml/README.md."}
          </p>
        </Card>

        <CustomModelClient
          documents={readyDocuments}
          initialPredictions={predictions.map((p) => ({
            id: p.id,
            documentId: p.documentId,
            fileName: p.document.fileName,
            fileType: p.document.fileType,
            predictedClass: p.predictedClass,
            confidence: p.confidence,
            scores: p.scores as Record<string, number>,
            modelVersion: p.modelVersion,
            modelSource: p.modelSource,
            createdAt: p.createdAt.toISOString(),
          }))}
        />
      </div>
    </div>
  );
}
