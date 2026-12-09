export interface ContextRuntimeSettings {
  includeFromMe: boolean;
  baseMessageWindow: number;
  characterLimit: number;
  redundancyMessageWindow: number;
}

export const DEFAULT_CONTEXT_SETTINGS: ContextRuntimeSettings = {
  includeFromMe: true,
  baseMessageWindow: 10,
  characterLimit: 6000,
  redundancyMessageWindow: 10,
};
