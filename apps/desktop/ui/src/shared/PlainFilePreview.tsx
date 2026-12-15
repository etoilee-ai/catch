import { lazy, Suspense } from "react";
import type { PlainFilePreviewProps } from "./PierreFile";
export type { PlainFilePreviewProps } from "./PierreFile";
import "./PlainFilePreview.css";

const PierreFile = lazy(() => import("./PierreFile"));

export function PlainFilePreview(props: PlainFilePreviewProps) {
  return (
    <Suspense fallback={<pre className="plain-file-fallback">{props.text}</pre>}>
      <PierreFile key={`${props.path}:${props.firstLine ?? 1}:${props.selectedLine ?? ""}`} {...props} />
    </Suspense>
  );
}
