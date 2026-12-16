import { createHash, randomUUID } from "node:crypto";
import type { AiToolDefinition } from "./ai-types.js";
import type { AiClient } from "./openai-compatible-client.js";
import type { WebSearchTool } from "./web-search-tool.js";
import type { ImageInputSettingsService } from "./image-input-settings-service.js";
import type { AiMutationResult, AiRepository } from "./ai-repository.js";
import {
  normalizeAiBaseUrl,
  type AiCallResult,
  type AiChatRequest,
  type AiProviderConfiguration,
  type AiProviderRecord,
  type AiProviderRouteRecord,
  type AiProviderRouteView,
  type AiProviderTestCheck,
  type AiProviderTestResult,
  type AiProviderView,
  type AiRouteConfiguration,
  type WebSearchPolicy,
} from "./ai-types.js";
import {
  isProviderSecretConfigured,
  type SecretResolver,
} from "./secret-resolver.js";
import {
  imageCapabilityProbeDataUrl,
  isValidImageCapabilityProbeDataUrl,
} from "./image-capability-probe.js";

const capabilityProbeMaxOutputTokens = 1024;

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function probeCheck(
  name: AiProviderTestCheck["name"],
  result: AiCallResult,
  attempts: number,
  durationMs: number,
  verified = result.status === "succeeded",
  mismatchCode: string | null = null,
  responsePreview: string | null = null,
): AiProviderTestCheck {
  return {
    name,
    status: verified ? "verified" : "failed",
    attempts,
    durationMs,
    errorCode:
      result.status === "failed" ? result.code : verified ? null : mismatchCode,
    httpStatus: result.diagnostics?.httpStatus ?? null,
    providerRequestId: result.diagnostics?.providerRequestId ?? null,
    responsePreview,
  };
}

function probeResponsePreview(result: AiCallResult): string | null {
  if (result.status === "failed") return null;
  const sanitized = Array.from(result.text, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || (codePoint >= 127 && codePoint <= 159)
      ? " "
      : character;
  }).join("");
  const normalized = sanitized.replace(/\s+/gu, " ").trim();
  if (normalized.length === 0) return "(empty response)";
  return normalized.length <= 160 ? normalized : `${normalized.slice(0, 159)}…`;
}

function checkMessage(check: AiProviderTestCheck): string {
  const labels: Record<AiProviderTestCheck["name"], string> = {
    connectivity: "Connection",
    functionCalling: "Function Calling",
    hostedWebSearch: "Hosted web search",
    imageInput: "Image input",
  };
  if (check.status === "verified") {
    return `${labels[check.name]} verified`;
  }
  if (check.status === "unknown") {
    return "Function Calling 尚未验证：本次未观察到工具调用，请重试测试";
  }
  const diagnostics = [
    check.errorCode,
    check.httpStatus === null ? null : `HTTP ${check.httpStatus}`,
    `${check.attempts} attempt${check.attempts === 1 ? "" : "s"}`,
    `${check.durationMs} ms`,
  ].filter((part): part is string => part !== null);
  return `${labels[check.name]} failed (${diagnostics.join(", ")})`;
}

function imageProbeAnswerVerified(result: AiCallResult): boolean {
  if (result.status === "failed") return false;
  const normalized = result.text.toLocaleLowerCase("en-US");
  const colors = [
    /\bred\b/u.test(normalized) || normalized.includes("红"),
    /\bgreen\b/u.test(normalized) || normalized.includes("绿"),
    /\bblue\b/u.test(normalized) || normalized.includes("蓝"),
  ];
  return colors.filter(Boolean).length === 3;
}

export const capabilityProbeTool: AiToolDefinition = {
  name: "capability_probe",
  description: "A harmless tool used only to verify function calling.",
  parameters: {
    type: "object",
    properties: {
      acknowledgement: { type: "string", enum: ["bubblepilot-probe"] },
      note: {
        type: "string",
        description: "Optional note. Leave unused for this probe.",
      },
    },
    required: ["acknowledgement"],
    additionalProperties: false,
  },
};

function functionProbeVerified(
  result: AiCallResult,
  compatible = false,
): boolean {
  if (result.status !== "succeeded" || result.toolCalls?.length !== 1)
    return false;
  const call = result.toolCalls[0]!;
  if (!call.id.trim() || call.name !== "capability_probe") return false;
  try {
    const args: unknown = JSON.parse(call.arguments);
    return (
      args !== null &&
      typeof args === "object" &&
      !Array.isArray(args) &&
      Object.keys(args).length === (compatible ? 1 : 2) &&
      (compatible ? !("note" in args) : "note" in args && args.note === null) &&
      "acknowledgement" in args &&
      args.acknowledgement === "bubblepilot-probe"
    );
  } catch {
    return false;
  }
}

/** Separate administrative probes from chats and from other clicks. */
function probeIdentity(
  provider: AiProviderRecord,
  runId: string,
  phase: string,
  turn = 1,
) {
  return {
    clientRequestId: `provider-probe:${runId}:${phase}:${turn}`,
    ...(provider.sessionAffinity === "session-id-header"
      ? {
          sessionId: createHash("sha256")
            .update(`provider-probe\0${provider.id}\0${runId}\0${phase}`)
            .digest("hex"),
        }
      : {}),
  };
}

async function probeWithRetry(
  client: AiClient,
  provider: AiProviderRecord,
  request: AiChatRequest,
  maxAttempts: number,
  verify?: (result: AiCallResult) => boolean,
): Promise<{ result: AiCallResult; attempts: number; durationMs: number }> {
  let attempts = 0;
  let durationMs = 0;
  let result: AiCallResult;
  do {
    attempts += 1;
    result = await client.call(provider, request);
    durationMs += result.durationMs;
    if (
      result.status === "succeeded" &&
      (verify === undefined || verify(result))
    ) {
      break;
    }
    if (result.status === "failed" && !result.retryable) break;
    if (attempts < maxAttempts) await delay(250);
  } while (attempts < maxAttempts);
  return { result, attempts, durationMs };
}

export class AiManagementService {
  constructor(
    private readonly repository: AiRepository,
    private readonly client: AiClient,
    private readonly secrets: SecretResolver,
    private readonly localWebSearchEnabled = false,
    private readonly searchTool?: WebSearchTool,
    private readonly imageProbeDataUrl = imageCapabilityProbeDataUrl,
    private readonly imageInputSettings?: ImageInputSettingsService,
  ) {}

  async listProviders(): Promise<readonly AiProviderView[]> {
    return Promise.all(
      (await this.repository.listProviders()).map((provider) =>
        this.providerView(provider),
      ),
    );
  }

  async getProvider(providerId: string): Promise<AiProviderView | null> {
    const provider = await this.repository.getProvider(providerId);
    return provider === null ? null : this.providerView(provider);
  }

  async createProvider(
    configuration: AiProviderConfiguration,
  ): Promise<AiMutationResult<AiProviderView>> {
    return this.mapProviderMutation(
      await this.repository.createProvider(
        this.normalizeProvider(configuration),
      ),
    );
  }

  async updateProvider(
    providerId: string,
    expectedVersion: number,
    configuration: AiProviderConfiguration,
  ): Promise<AiMutationResult<AiProviderView>> {
    return this.mapProviderMutation(
      await this.repository.updateProvider(
        providerId,
        expectedVersion,
        this.normalizeProvider(configuration),
      ),
    );
  }

  async setProviderEnabled(
    providerId: string,
    expectedVersion: number,
    enabled: boolean,
  ): Promise<AiMutationResult<AiProviderView>> {
    return this.mapProviderMutation(
      await this.repository.setProviderEnabled(
        providerId,
        expectedVersion,
        enabled,
      ),
    );
  }

  async reorderProviders(
    providers: readonly { id: string; expectedVersion: number }[],
  ): Promise<AiMutationResult<readonly AiProviderView[]>> {
    const result = await this.repository.reorderProviders(providers);
    if (result.status !== "ok") {
      return result;
    }
    return {
      status: "ok",
      value: await Promise.all(
        result.value.map((provider) => this.providerView(provider)),
      ),
    };
  }

  async deleteProvider(
    providerId: string,
    expectedVersion: number,
  ): Promise<AiMutationResult<AiProviderView>> {
    return this.mapProviderMutation(
      await this.repository.deleteProvider(providerId, expectedVersion),
    );
  }

  async resetProviderHealth(
    providerId: string,
  ): Promise<AiProviderView | null> {
    const health = await this.repository.resetProviderHealth(providerId);
    if (health === null) {
      return null;
    }
    return this.getProvider(providerId);
  }

  async testProvider(providerId: string): Promise<AiProviderTestResult | null> {
    const provider = await this.repository.getProvider(providerId);
    if (provider === null) {
      return null;
    }
    const probeId = randomUUID();
    const result = await this.client.call(provider, {
      ...probeIdentity(provider, probeId, "connectivity"),
      messages: [
        {
          role: "user",
          content: `Connectivity test. Reply with the single word OK. Probe ID: ${probeId}:connectivity.`,
        },
      ],
      // Reasoning-capable OpenAI-compatible models may consume hundreds of
      // tokens internally before producing assistant content. Give every
      // capability probe enough output budget so thinking never truncates the
      // final verification answer.
      maxOutputTokens: capabilityProbeMaxOutputTokens,
      temperature: 0,
    });
    let functionCalling: "verified" | "failed" | "unknown" = "unknown";
    let hostedWebSearch: "verified" | "failed" | "unknown" = "unknown";
    let imageInput: "verified" | "failed" | "unknown" = "unknown";
    const checks: AiProviderTestCheck[] = [
      probeCheck("connectivity", result, 1, result.durationMs),
    ];
    let totalDurationMs = result.durationMs;
    if (
      result.status === "succeeded" &&
      provider.capabilities?.functionCalling
    ) {
      const probeRequest: AiChatRequest = {
        ...probeIdentity(provider, probeId, "function"),
        messages: [
          {
            role: "user",
            content: `This is a harmless function-calling capability test. Use the native structured tool-call channel to call capability_probe exactly once with acknowledgement="bubblepilot-probe". Leave the optional note unused according to its schema. Do not print a tool call as text. After receiving the simulated tool result, reply with exactly its receipt value and nothing else; do not call another tool. No external action is performed. Probe ID: ${probeId}:function.`,
          },
        ],
        maxOutputTokens: capabilityProbeMaxOutputTokens,
        temperature: 0,
        tools: [capabilityProbeTool],
        toolChoice: "auto",
      };
      const functionProbe = await this.client.call(provider, probeRequest);
      const validCall = functionProbeVerified(
        functionProbe,
        provider.toolSchemaMode === "compatible",
      );
      const notObserved =
        functionProbe.status === "succeeded" &&
        !functionProbe.toolCalls?.length;
      let checkedResult = functionProbe;
      let calls = 1;
      let durationMs = functionProbe.durationMs;
      let verified = false;
      let mismatchCode = notObserved
        ? "AI_FUNCTION_PROBE_NOT_OBSERVED"
        : "AI_FUNCTION_PROBE_MISMATCH";
      if (validCall && functionProbe.status === "succeeded") {
        // A fresh receipt is visible only in the tool output: an arbitrary OK
        // cannot prove that the upstream accepted and read the client result.
        const receipt = `probe-complete-${randomUUID()}`;
        checkedResult = await this.client.call(provider, {
          ...probeIdentity(provider, probeId, "function", 2),
          messages: [
            ...probeRequest.messages,
            {
              role: "assistant",
              content: functionProbe.text,
              toolCalls: functionProbe.toolCalls!,
            },
            {
              role: "tool",
              toolCallId: functionProbe.toolCalls![0]!.id,
              content: JSON.stringify({ status: "succeeded", receipt }),
            },
          ],
          maxOutputTokens: capabilityProbeMaxOutputTokens,
          temperature: 0,
          // No tools on the closing turn. Never dispatch a business tool or
          // enter an unbounded loop if the provider requests another call.
        });
        calls++;
        durationMs += checkedResult.durationMs;
        verified =
          checkedResult.status === "succeeded" &&
          !checkedResult.toolCalls?.length &&
          checkedResult.text.trim() === receipt;
        mismatchCode = "AI_FUNCTION_PROBE_ROUNDTRIP_MISMATCH";
      }
      totalDurationMs += durationMs;
      functionCalling = verified
        ? "verified"
        : notObserved
          ? "unknown"
          : "failed";
      const check = probeCheck(
        "functionCalling",
        checkedResult,
        calls,
        durationMs,
        verified,
        mismatchCode,
      );
      check.status = functionCalling;
      checks.push(check);
    }
    if (
      result.status === "succeeded" &&
      provider.capabilities?.hostedWebSearch
    ) {
      const searchProbe = await this.client.call(provider, {
        ...probeIdentity(provider, probeId, "search"),
        messages: [
          {
            role: "user",
            content: `Capability test. Search the web for the official OpenAI website and reply with OK. Probe ID: ${probeId}:search.`,
          },
        ],
        maxOutputTokens: capabilityProbeMaxOutputTokens,
        temperature: 0,
        webSearch: "auto",
      });
      totalDurationMs += searchProbe.durationMs;
      hostedWebSearch =
        searchProbe.status === "succeeded" ? "verified" : "failed";
      checks.push(
        probeCheck("hostedWebSearch", searchProbe, 1, searchProbe.durationMs),
      );
    }
    if (result.status === "succeeded" && provider.capabilities?.imageInput) {
      if (!isValidImageCapabilityProbeDataUrl(this.imageProbeDataUrl)) {
        imageInput = "failed";
        checks.push(
          probeCheck(
            "imageInput",
            {
              status: "failed",
              category: "configuration",
              code: "AI_IMAGE_PROBE_ASSET_INVALID",
              summary: "The built-in image capability probe is invalid.",
              retryable: false,
              fallbackAllowed: false,
              countsForDegrade: false,
              durationMs: 0,
            },
            0,
            0,
          ),
        );
      } else {
        let imageDetail: "low" | "high" | "auto" = "high";
        try {
          imageDetail =
            (await this.imageInputSettings?.resolve())?.detail ?? "high";
        } catch {
          // Capability testing must remain available when the optional global
          // settings read fails. High is the conservative quality fallback.
        }
        const imageProbe = await probeWithRetry(
          this.client,
          provider,
          {
            ...probeIdentity(provider, probeId, "image"),
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `Image capability test v4. The image contains three large labeled vertical color panels. Read all three labels and identify each panel color. Reply with only the three color names from left to right. Probe ID: ${probeId}:image.`,
                  },
                  {
                    type: "image",
                    dataUrl: this.imageProbeDataUrl,
                    detail:
                      provider.apiKind === "responses" ? "auto" : imageDetail,
                    label: "capability probe",
                  },
                ],
              },
            ],
            maxOutputTokens: capabilityProbeMaxOutputTokens,
            temperature: 0,
          },
          2,
          imageProbeAnswerVerified,
        );
        totalDurationMs += imageProbe.durationMs;
        const imageVerified = imageProbeAnswerVerified(imageProbe.result);
        imageInput = imageVerified ? "verified" : "failed";
        checks.push(
          probeCheck(
            "imageInput",
            imageProbe.result,
            imageProbe.attempts,
            imageProbe.durationMs,
            imageVerified,
            "AI_IMAGE_PROBE_MISMATCH",
            imageVerified ? null : probeResponsePreview(imageProbe.result),
          ),
        );
      }
    }
    if (result.status === "succeeded") {
      await this.repository.updateProviderCapabilityProbe(providerId, {
        functionCalling,
        hostedWebSearch,
        imageInput,
        checkedAt: new Date().toISOString(),
      });
    }
    return result.status === "succeeded"
      ? {
          success: true,
          providerId,
          model: provider.model,
          durationMs: totalDurationMs,
          errorCode: null,
          message: [...checks.map(checkMessage)].join(" "),
          checks,
        }
      : {
          success: false,
          providerId,
          model: provider.model,
          durationMs: totalDurationMs,
          errorCode: result.code,
          message: checkMessage(checks[0]!),
          checks,
        };
  }

  async listRoutes(): Promise<readonly AiProviderRouteView[]> {
    return Promise.all(
      (await this.repository.listRoutes()).map((route) =>
        this.routeView(route),
      ),
    );
  }

  async getRoute(routeId: string): Promise<AiProviderRouteView | null> {
    const route = await this.repository.getRoute(routeId);
    return route === null ? null : this.routeView(route);
  }

  async isRoutePublishable(
    routeId: string,
    webSearch: WebSearchPolicy = "disabled",
    requiresTools = false,
  ): Promise<boolean> {
    const route = await this.repository.getRoute(routeId);
    if (route === null || !route.enabled) {
      return false;
    }
    const providers = await this.repository.listProviders();
    const configured =
      route.providerIds.length === 0
        ? providers
        : route.providerIds.flatMap((providerId) => {
            const provider = providers.find(
              (candidate) => candidate.id === providerId,
            );
            return provider === undefined ? [] : [provider];
          });
    const available = configured.filter(
      (provider) =>
        provider.enabled &&
        isProviderSecretConfigured(provider, this.secrets) &&
        (!requiresTools ||
          (provider.capabilities?.functionCalling === true &&
            provider.capabilityProbe?.functionCalling === "verified")),
    );
    if (webSearch === "disabled") return available.length > 0;
    const localWebSearchReady =
      this.localWebSearchEnabled &&
      this.searchTool !== undefined &&
      (await this.searchTool.isReady());
    const searchable = available.filter((provider) => {
      const hosted =
        provider.apiKind === "responses" &&
        provider.capabilities?.hostedWebSearch === true &&
        provider.capabilityProbe?.hostedWebSearch === "verified";
      const local =
        localWebSearchReady &&
        provider.capabilities?.functionCalling === true &&
        provider.capabilityProbe?.functionCalling === "verified";
      return hosted || local;
    });
    return searchable.length > 0;
  }

  async createRoute(
    configuration: AiRouteConfiguration,
  ): Promise<AiMutationResult<AiProviderRouteView>> {
    return this.mapRouteMutation(
      await this.repository.createRoute(configuration),
    );
  }

  async updateRoute(
    routeId: string,
    expectedVersion: number,
    configuration: AiRouteConfiguration,
  ): Promise<AiMutationResult<AiProviderRouteView>> {
    return this.mapRouteMutation(
      await this.repository.updateRoute(
        routeId,
        expectedVersion,
        configuration,
      ),
    );
  }

  async setRouteEnabled(
    routeId: string,
    expectedVersion: number,
    enabled: boolean,
  ): Promise<AiMutationResult<AiProviderRouteView>> {
    return this.mapRouteMutation(
      await this.repository.setRouteEnabled(routeId, expectedVersion, enabled),
    );
  }

  async deleteRoute(
    routeId: string,
    expectedVersion: number,
  ): Promise<AiMutationResult<AiProviderRouteView>> {
    return this.mapRouteMutation(
      await this.repository.deleteRoute(routeId, expectedVersion),
    );
  }

  private normalizeProvider(
    configuration: AiProviderConfiguration,
  ): AiProviderConfiguration {
    return {
      ...configuration,
      baseUrl: normalizeAiBaseUrl(configuration.baseUrl),
      sessionAffinity: configuration.sessionAffinity ?? "disabled",
      toolSchemaMode: configuration.toolSchemaMode ?? "strict",
      reasoningEffort: configuration.reasoningEffort ?? "default",
      reasoningPassthrough: configuration.reasoningPassthrough ?? "disabled",
      capabilities: configuration.capabilities ?? {
        functionCalling: false,
        hostedWebSearch: false,
        imageInput: false,
      },
    };
  }

  private async providerView(
    provider: AiProviderRecord,
  ): Promise<AiProviderView> {
    const health = await this.repository.getProviderHealth(provider.id);
    if (health === null) {
      throw new Error(`AI provider health '${provider.id}' does not exist.`);
    }
    const safeProvider = { ...provider };
    delete safeProvider.secret;
    delete safeProvider.secretRef;
    return {
      ...safeProvider,
      secretConfigured: isProviderSecretConfigured(provider, this.secrets),
      health,
      capabilityProbe: provider.capabilityProbe ?? {
        functionCalling: "unknown",
        hostedWebSearch: "unknown",
        imageInput: "unknown",
        checkedAt: null,
      },
    };
  }

  private async routeView(
    route: AiProviderRouteRecord,
  ): Promise<AiProviderRouteView> {
    const providers = await this.repository.listProviders();
    const configuredProviderIds = [...route.providerIds];
    const candidateIds =
      configuredProviderIds.length === 0
        ? providers.map((provider) => provider.id)
        : configuredProviderIds;
    const storedSnapshot = await this.repository.getRouteSnapshot(route.id);
    const selection =
      storedSnapshot === null
        ? null
        : await this.repository.selectCandidates({
            ...storedSnapshot,
            providers: storedSnapshot.providers.filter(
              (provider) =>
                provider.enabled &&
                isProviderSecretConfigured(provider, this.secrets),
            ),
          });
    const effectiveProviderIds =
      selection?.candidates.map((candidate) => candidate.provider.id) ?? [];
    return {
      ...route,
      configuredProviderIds,
      effectiveProviderIds,
      unavailableProviderIds: candidateIds.filter(
        (providerId) => !effectiveProviderIds.includes(providerId),
      ),
    };
  }

  private async mapProviderMutation(
    result: AiMutationResult<AiProviderRecord>,
  ): Promise<AiMutationResult<AiProviderView>> {
    return result.status === "ok"
      ? { status: "ok", value: await this.providerView(result.value) }
      : result;
  }

  private async mapRouteMutation(
    result: AiMutationResult<AiProviderRouteRecord>,
  ): Promise<AiMutationResult<AiProviderRouteView>> {
    return result.status === "ok"
      ? { status: "ok", value: await this.routeView(result.value) }
      : result;
  }
}
