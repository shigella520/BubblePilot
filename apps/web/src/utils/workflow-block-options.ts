export interface AsrProviderOption {
  id: string;
  name: string;
  model: string;
  enabled: boolean;
}

/**
 * Fills the speech-recognition service select of transcribe-audio blocks.
 * Every editor that renders action blocks must call this, otherwise the
 * select is empty even though a provider is configured.
 */
export function withAsrProviderOptions<
  C extends { name: string },
  T extends { type: string; config: readonly C[] },
>(blocks: readonly T[], providers: readonly AsrProviderOption[]): T[] {
  const options = providers.map((provider) => ({
    value: provider.id,
    label: `${provider.name} · ${provider.model}${provider.enabled ? "" : "（已停用）"}`,
  }));
  return blocks.map((block) =>
    block.type === "transcribe-audio"
      ? {
          ...block,
          config: block.config.map((item) =>
            item.name === "asrProviderId" ? { ...item, options } : item,
          ),
        }
      : block,
  );
}
