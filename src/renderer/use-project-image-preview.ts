import { useCallback, useSyncExternalStore } from "react";
import type { ProjectState } from "../shared/contracts.js";
import { getProjectCover, getProjectLogo } from "./api.js";
import { ImagePreviews, useImagePreview } from "./image-preview.js";
import { useReadyRuntimeGeneration } from "./runtime-connection.js";

// The sidebar and project card can use the same image at the same time.
const images = new ImagePreviews();

// An automatic cover leaves the project's timestamp alone, so its lists hear of it here.
const coverChanges = new Map<string, number>();
const coverListeners = new Set<() => void>();
function subscribeCovers(listener: () => void): () => void {
  coverListeners.add(listener);
  return () => coverListeners.delete(listener);
}

/** Has the lists showing the project read its cover again. */
export function projectCoverChanged(projectId: string): void {
  coverChanges.set(projectId, (coverChanges.get(projectId) ?? 0) + 1);
  for (const listener of coverListeners) listener();
}

export function useProjectImagePreview(project: ProjectState, kind: "cover" | "logo" | undefined) {
  const { id, updatedAt } = project;
  const runtime = useReadyRuntimeGeneration();
  const covers = () => coverChanges.get(id) ?? 0;
  const changes = useSyncExternalStore(subscribeCovers, covers, covers);
  const load = useCallback(() => kind === "logo" ? getProjectLogo(id) : getProjectCover(id), [id, kind]);
  // The project timestamp requests a check. The image's bytes decide whether to change the URL.
  return useImagePreview(kind ? JSON.stringify([id, kind]) : undefined, `${runtime}:${updatedAt}:${changes}`, load, images);
}
