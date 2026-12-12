import { z } from "zod";
import {
  DEFAULT_CONTEXT_SETTINGS,
  type ContextRuntimeSettings,
} from "../shared/context-settings.js";

export {
  DEFAULT_CONTEXT_SETTINGS,
  type ContextRuntimeSettings,
} from "../shared/context-settings.js";

/**
 * Global context settings. The window fields are frozen into each execution's
 * context snapshot; orderingDelayMs only gates the first history freeze and is
 * deliberately kept out of snapshots.
 */
export interface ContextGlobalSettings extends ContextRuntimeSettings {
  orderingDelayMs: number;
}

export const DEFAULT_ORDERING_DELAY_MS = 1_000;
export const DEFAULT_CONTEXT_GLOBAL_SETTINGS: ContextGlobalSettings = {
  ...DEFAULT_CONTEXT_SETTINGS,
  orderingDelayMs: DEFAULT_ORDERING_DELAY_MS,
};

export interface ContextSettingsView extends ContextGlobalSettings {
  source: "defaults" | "database";
  version: number;
  updatedAt: string | null;
}

export const contextSettingsUpdateSchema = z
  .object({
    includeFromMe: z.boolean().default(true),
    baseMessageWindow: z.number().int().min(1).max(50),
    characterLimit: z.number().int().min(100).max(60_000),
    redundancyMessageWindow: z.number().int().min(1).max(50),
    orderingDelayMs: z
      .number()
      .int()
      .min(0)
      .max(5_000)
      .default(DEFAULT_ORDERING_DELAY_MS),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export type ContextSettingsUpdate = z.infer<typeof contextSettingsUpdateSchema>;
