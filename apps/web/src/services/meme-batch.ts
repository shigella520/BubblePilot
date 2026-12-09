import { ApiError, apiRequest, type ApiSchema } from "./api.js";

export type MemeCollection = ApiSchema<"MemeCollection">;
export interface MemeAsset {
  collectionId: string | null;
  collectionName: string | null;
  id: string;
  name: string;
  description: string;
  tags: string[];
  summary: string | null;
  candidateSummary: string | null;
  usageCount: number;
  lastUsedAt: string | null;
  summaryStatus: string;
  summaryError: string | null;
  enabled: boolean;
  version: number;
  mimeType: string;
}
export type SelectionItem = ApiSchema<"MemeSelectionItem">;
export type BatchAction = ApiSchema<"MemeBatchAction">;
export interface BatchResult {
  id: string;
  status: ApiSchema<"MemeBatchResult">["status"] | "unknown";
  version?: number;
}
export async function reconcileMemeBatch(
  items: SelectionItem[],
  action: BatchAction,
): Promise<BatchResult[]> {
  const out: BatchResult[] = [];
  for (const item of items) {
    try {
      const asset = await apiRequest<{
        version: number;
        enabled: boolean;
        collectionId: string | null;
      }>(`/api/v1/memes/${item.id}`, { signal: AbortSignal.timeout(10000) });
      const reached =
        action.type === "move"
          ? asset.collectionId === action.collectionId
          : action.type === "enable"
            ? asset.enabled === action.enabled
            : false;
      out.push({
        id: item.id,
        status: reached ? "succeeded" : "conflict",
        version: asset.version,
      });
    } catch (e) {
      out.push({
        id: item.id,
        status:
          e instanceof ApiError && e.status === 404
            ? action.type === "delete"
              ? "succeeded"
              : "missing"
            : "unknown",
      });
    }
  }
  return out;
}
export async function submitMemeBatch(
  items: SelectionItem[],
  action: BatchAction,
): Promise<BatchResult[]> {
  try {
    return (
      await apiRequest<{ items: BatchResult[] }>("/api/v1/memes/batch", {
        signal: AbortSignal.timeout(30000),
        method: "POST",
        body: JSON.stringify({ items, action }),
      })
    ).items;
  } catch {
    return reconcileMemeBatch(items, action);
  }
}
