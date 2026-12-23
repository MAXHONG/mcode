import { lazy, Suspense } from "react";
import { useOpenClickedLink } from "@/company-sites/links.js";
import type { PptxPreviewViewerLabels } from "@/components/ui/pptx-preview-viewer.js";
import type { PptxElementReferenceSource } from "@/lib/pptxElementReference.js";
import type { PptxReferencePreviewNavigation } from "@/lib/codeViewer.js";

const PptxPreviewViewer = lazy(() =>
  import("@/components/ui/pptx-preview-viewer.js").then((module) => ({
    default: module.PptxPreviewViewer,
  })),
);

export function PptxPreviewContent({
  data,
  fileName,
  labels,
  onOpenBrowserUrl,
  referenceSource,
  referenceNavigation,
  referenceNavigationReady,
}: {
  data: ArrayBuffer;
  labels: PptxPreviewViewerLabels;
  fileName?: string;
  referenceSource?: PptxElementReferenceSource;
  referenceNavigation?: PptxReferencePreviewNavigation;
  referenceNavigationReady?: boolean;
  onOpenBrowserUrl?: (url: string) => void;
}) {
  const openLink = useOpenClickedLink(onOpenBrowserUrl);
  return (
    <Suspense
      fallback={<div className="p-3 text-ui-base text-foreground-subtle">{labels.loading}</div>}
    >
      <PptxPreviewViewer
        data={data}
        fileName={fileName}
        labels={labels}
        onOpenBrowserUrl={openLink}
        {...(referenceSource ? { referenceSource } : {})}
        {...(referenceNavigation ? { referenceNavigation } : {})}
        referenceNavigationReady={referenceNavigationReady}
        className="h-full"
      />
    </Suspense>
  );
}
