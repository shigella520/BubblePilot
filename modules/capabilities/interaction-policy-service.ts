import { ApplicationError } from "../shared/errors.js";
import type {
  IdleCapabilityConfig,
  InteractionCapability,
  InteractionPolicyRule,
  InteractionPolicyUpsertInput,
  ScheduledCapabilityConfig,
} from "./interaction-policy-types.js";
import type { PostgresInteractionPolicyRepository } from "./postgres-interaction-policy-repository.js";

export class InteractionPolicyService {
  constructor(readonly repository: PostgresInteractionPolicyRepository) {}

  listPolicies(
    filters: {
      workflowId?: string;
      capability?: InteractionCapability;
      chatId?: string;
    } = {},
  ): Promise<InteractionPolicyRule[]> {
    return this.repository.listPolicies(filters);
  }

  upsertPolicy(
    input: InteractionPolicyUpsertInput,
  ): Promise<InteractionPolicyRule> {
    return this.repository.upsertPolicy(input);
  }

  async deletePolicy(id: string): Promise<{ deleted: true; id: string }> {
    const deleted = await this.repository.deletePolicy(id);
    if (!deleted) {
      throw new ApplicationError(
        "INTERACTION_POLICY_NOT_FOUND",
        "Interaction policy was not found.",
        404,
      );
    }
    return { deleted: true, id };
  }

  evaluateForProviderChat(
    workflowId: string,
    capability: InteractionCapability,
    providerChatId: string,
  ): Promise<{
    hasPolicies: boolean;
    enabled: boolean;
    config: Record<string, unknown>;
  }> {
    return this.repository.evaluateForProviderChat(
      workflowId,
      capability,
      providerChatId,
    );
  }

  evaluateForChatId(
    workflowId: string,
    capability: InteractionCapability,
    chatId: string,
  ): Promise<{
    hasPolicies: boolean;
    enabled: boolean;
    config: Record<string, unknown>;
  }> {
    return this.repository.evaluateForChatId(workflowId, capability, chatId);
  }

  listEffectiveChats(
    workflowId: string,
    capability: InteractionCapability,
  ): Promise<{
    chatIds: string[];
    providerChatIds: string[];
    config: Record<string, unknown>;
  } | null> {
    return this.repository.listEffectiveChats(workflowId, capability);
  }

  resolveScheduledConfig(
    workflowId: string,
    providerChatId: string,
  ): Promise<{
    hasPolicies: boolean;
    allowed: boolean;
    config: ScheduledCapabilityConfig;
  }> {
    return this.repository.resolveScheduledConfig(workflowId, providerChatId);
  }

  resolveIdleEffectiveState(workflowId: string): Promise<{
    hasPolicies: boolean;
    providerChatIds: string[];
    config: IdleCapabilityConfig;
  }> {
    return this.repository.resolveIdleEffectiveState(workflowId);
  }
}
