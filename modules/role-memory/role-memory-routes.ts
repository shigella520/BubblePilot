import { z } from "zod";

import type { HttpRouteKit } from "../shared/http-route.js";
import type { RoleMemoryService } from "./role-memory-service.js";
import {
  DEFAULT_ROLE_MEMORY_SETTINGS,
  roleMemoryDocumentEditSchema,
  roleMemoryRollbackSchema,
  roleMemorySettingsUpdateSchema,
  roleMemoryTriggerReflectionSchema,
} from "./role-memory-types.js";

const workflowParamSchema = z.object({ workflowId: z.string().uuid() });
const documentParamSchema = z.object({ documentId: z.string().uuid() });

export function registerRoleMemoryRoutes(
  kit: HttpRouteKit,
  service: RoleMemoryService,
): void {
  kit.route({
    method: "get",
    url: "/api/v1/role-memory/workflows/:workflowId",
    access: "admin",
    schema: { params: workflowParamSchema },
    handler: async (request) => {
      const { workflowId } = workflowParamSchema.parse(request.params);
      return {
        data: await service.getOverview(workflowId),
        defaults: DEFAULT_ROLE_MEMORY_SETTINGS,
      };
    },
  });

  kit.route({
    method: "put",
    url: "/api/v1/role-memory/workflows/:workflowId/settings",
    access: "sensitive",
    audit: {
      action: "role-memory.settings.update",
      targetType: "workflow",
    },
    schema: {
      params: workflowParamSchema,
      body: roleMemorySettingsUpdateSchema,
    },
    handler: async (request) => {
      const { workflowId } = workflowParamSchema.parse(request.params);
      const body = roleMemorySettingsUpdateSchema.parse(request.body);
      return {
        data: await service.saveSettings({
          workflowId,
          ...body,
        }),
      };
    },
  });

  kit.route({
    method: "get",
    url: "/api/v1/role-memory/workflows/:workflowId/documents",
    access: "sensitive",
    audit: {
      action: "role-memory.document.view",
      targetType: "workflow",
    },
    schema: { params: workflowParamSchema },
    handler: async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const { workflowId } = workflowParamSchema.parse(request.params);
      return {
        data: await service.listDocumentsWithContent(workflowId),
      };
    },
  });

  kit.route({
    method: "put",
    url: "/api/v1/role-memory/documents/:documentId",
    access: "sensitive",
    audit: {
      action: "role-memory.document.update",
      targetType: "role-memory-document",
    },
    schema: {
      params: documentParamSchema,
      body: roleMemoryDocumentEditSchema,
    },
    handler: async (request) => {
      const { documentId } = documentParamSchema.parse(request.params);
      const body = roleMemoryDocumentEditSchema.parse(request.body);
      return {
        data: await service.editDocument({
          documentId,
          contentMarkdown: body.contentMarkdown,
          changeReason: body.changeReason,
          expectedVersionNumber: body.expectedVersionNumber,
          actor: "admin",
        }),
      };
    },
  });

  kit.route({
    method: "get",
    url: "/api/v1/role-memory/documents/:documentId/versions",
    access: "sensitive",
    audit: {
      action: "role-memory.document.view",
      targetType: "role-memory-document",
    },
    schema: { params: documentParamSchema },
    handler: async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const { documentId } = documentParamSchema.parse(request.params);
      return {
        data: await service.listVersions(documentId),
      };
    },
  });

  kit.route({
    method: "post",
    url: "/api/v1/role-memory/documents/:documentId/rollback",
    access: "sensitive",
    audit: {
      action: "role-memory.document.rollback",
      targetType: "role-memory-document",
    },
    schema: {
      params: documentParamSchema,
      body: roleMemoryRollbackSchema,
    },
    handler: async (request) => {
      const { documentId } = documentParamSchema.parse(request.params);
      const body = roleMemoryRollbackSchema.parse(request.body);
      return {
        data: await service.rollbackDocument({
          documentId,
          targetVersionId: body.targetVersionId,
          ...(body.reason === undefined ? {} : { reason: body.reason }),
          actor: "admin",
        }),
      };
    },
  });

  kit.route({
    method: "post",
    url: "/api/v1/role-memory/documents/:documentId/clear",
    access: "sensitive",
    audit: {
      action: "role-memory.document.clear",
      targetType: "role-memory-document",
    },
    schema: { params: documentParamSchema },
    handler: async (request) => {
      const { documentId } = documentParamSchema.parse(request.params);
      return {
        data: await service.clearDocument({
          documentId,
          actor: "admin",
        }),
      };
    },
  });

  kit.route({
    method: "post",
    url: "/api/v1/role-memory/workflows/:workflowId/reflect",
    access: "sensitive",
    audit: {
      action: "role-memory.reflection.trigger",
      targetType: "workflow",
    },
    schema: {
      params: workflowParamSchema,
      body: roleMemoryTriggerReflectionSchema,
    },
    handler: async (request) => {
      const { workflowId } = workflowParamSchema.parse(request.params);
      const body = roleMemoryTriggerReflectionSchema.parse(request.body);
      return {
        data: await service.triggerReflection({
          workflowId,
          scopeType: body.scopeType,
          chatId: body.chatId ?? null,
        }),
      };
    },
  });
}
