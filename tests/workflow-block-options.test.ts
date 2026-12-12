import { describe, expect, it } from "vitest";

import { withAsrProviderOptions } from "../apps/web/src/utils/workflow-block-options.js";

interface Block {
  type: string;
  config: {
    name: string;
    label: string;
    options?: readonly { value: string; label: string }[];
  }[];
}

describe("workflow editor ASR provider options", () => {
  const blocks: Block[] = [
    {
      type: "transcribe-audio",
      config: [{ name: "asrProviderId", label: "语音识别服务" }],
    },
    {
      type: "ai-chat",
      config: [{ name: "providerRouteId", label: "Provider 路由" }],
    },
  ];

  it("fills the transcribe-audio service select and leaves other blocks alone", () => {
    const result = withAsrProviderOptions(blocks, [
      {
        id: "00000000-0000-4000-8000-0000000000b1",
        name: "Fictional ASR",
        model: "qwen-audio-3.1-asr-flash",
        enabled: true,
      },
      {
        id: "00000000-0000-4000-8000-0000000000b2",
        name: "Backup ASR",
        model: "qwen3-asr-flash",
        enabled: false,
      },
    ]);
    expect(result[0]!.config[0]!.options).toEqual([
      {
        value: "00000000-0000-4000-8000-0000000000b1",
        label: "Fictional ASR · qwen-audio-3.1-asr-flash",
      },
      {
        value: "00000000-0000-4000-8000-0000000000b2",
        label: "Backup ASR · qwen3-asr-flash（已停用）",
      },
    ]);
    expect(result[1]).toBe(blocks[1]);
  });

  it("yields an explicit empty list when no service exists", () => {
    expect(withAsrProviderOptions(blocks, [])[0]!.config[0]!.options).toEqual(
      [],
    );
  });
});
