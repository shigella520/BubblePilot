import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { ApplicationError } from "../shared/errors.js";
import type { HttpRouteKit } from "../shared/http-route.js";
import {
  cancelTaskSchema,
  previewTaskSchema,
  taskSettingsSchema,
  taskStatusSchema,
  updateTaskSchema,
  validateSchedule,
} from "./task-policy.js";
import { schedulePreview, scheduleSummary } from "./task-schedule.js";
import type { TaskService } from "./task-service.js";

export function registerScheduledTaskRoutes(
  kit: HttpRouteKit,
  getTaskService: () => TaskService | undefined,
  adminActorId: (request: FastifyRequest) => string,
) {
  const taskService = () => {
    const service = getTaskService();
    if (!service)
      throw new ApplicationError(
        "TASKS_UNAVAILABLE",
        "定时任务服务不可用。",
        503,
      );
    return service;
  };
  const taskIdParam = (request: FastifyRequest) =>
    z.object({ taskId: z.string().uuid() }).parse(request.params).taskId;

  kit.route({
    method: "get",
    url: "/api/v1/scheduled-tasks",
    access: "admin",
    handler: async (request) => {
      const query = z
        .object({
          workflowId: z.string().uuid().optional(),
          chatId: z.string().uuid().optional(),
          status: taskStatusSchema.optional(),
          lifecycle: z
            .enum(["active", "paused", "completed", "cancelled"])
            .optional(),
          offset: z.coerce.number().int().min(0).max(100000).default(0),
          limit: z.coerce.number().int().min(1).max(50).default(20),
        })
        .parse(request.query);
      return { data: await taskService().list(query) };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/scheduled-tasks/preview",
    access: "admin",
    handler: (request) => {
      const input = previewTaskSchema.parse(request.body);
      const now = new Date();
      const exhausted =
        input.schedule.kind === "recurring" &&
        input.schedule.end.kind === "count" &&
        input.schedule.end.count === input.consumedCount;
      if (!exhausted)
        validateSchedule(
          input.schedule,
          input.timeZone,
          now,
          input.consumedCount,
        );
      return {
        data: {
          scheduleSummary: scheduleSummary(input.schedule),
          upcoming: schedulePreview(
            input.schedule,
            input.timeZone,
            now,
            input.consumedCount,
          ),
          timeZone: input.timeZone,
        },
      };
    },
  });
  kit.route({
    method: "get",
    url: "/api/v1/scheduled-tasks/:taskId",
    access: "sensitive",
    audit: { action: "scheduled-task.read", targetType: "scheduled-task" },
    handler: async (request) => {
      const q = z
        .object({
          offset: z.coerce.number().int().min(0).max(100000).default(0),
          limit: z.coerce.number().int().min(1).max(50).default(20),
        })
        .parse(request.query);
      return {
        data: await taskService().detail(
          taskIdParam(request),
          q.offset,
          q.limit,
        ),
      };
    },
  });
  kit.route({
    method: "delete",
    url: "/api/v1/scheduled-tasks/:taskId",
    access: "sensitive",
    audit: { action: "scheduled-task.delete", targetType: "scheduled-task" },
    handler: async (request) => {
      const { expectedVersion } = z
        .object({ expectedVersion: z.number().int().positive() })
        .strict()
        .parse(request.body);
      return {
        data: await taskService().remove(taskIdParam(request), expectedVersion),
      };
    },
  });
  kit.route({
    method: "patch",
    url: "/api/v1/scheduled-tasks/:taskId",
    access: "sensitive",
    audit: { action: "scheduled-task.update", targetType: "scheduled-task" },
    handler: async (request) => {
      const input = updateTaskSchema.parse({
        ...z.record(z.string(), z.unknown()).parse(request.body),
        id: taskIdParam(request),
      });
      return {
        data: await taskService().change(
          { kind: "admin", id: adminActorId(request) },
          input,
          false,
        ),
      };
    },
  });
  kit.route({
    method: "post",
    url: "/api/v1/scheduled-tasks/:taskId/cancel",
    access: "sensitive",
    audit: { action: "scheduled-task.cancel", targetType: "scheduled-task" },
    handler: async (request) => {
      const input = cancelTaskSchema.parse({
        ...z.record(z.string(), z.unknown()).parse(request.body),
        id: taskIdParam(request),
      });
      return {
        data: await taskService().change(
          { kind: "admin", id: adminActorId(request) },
          input,
          true,
        ),
      };
    },
  });
  const controlHandler =
    (op: "skip" | "resume" | "pause") => async (request: FastifyRequest) => {
      const input = cancelTaskSchema.parse({
        ...z.record(z.string(), z.unknown()).parse(request.body),
        id: taskIdParam(request),
      });
      return {
        data: await taskService().control(
          { kind: "admin", id: adminActorId(request) },
          input,
          op,
        ),
      };
    };
  kit.route({
    method: "post",
    url: "/api/v1/scheduled-tasks/:taskId/skip-next",
    access: "sensitive",
    audit: { action: "scheduled-task.skip", targetType: "scheduled-task" },
    handler: controlHandler("skip"),
  });
  kit.route({
    method: "post",
    url: "/api/v1/scheduled-tasks/:taskId/resume",
    access: "sensitive",
    audit: { action: "scheduled-task.resume", targetType: "scheduled-task" },
    handler: controlHandler("resume"),
  });
  kit.route({
    method: "post",
    url: "/api/v1/scheduled-tasks/:taskId/pause",
    access: "sensitive",
    audit: { action: "scheduled-task.pause", targetType: "scheduled-task" },
    handler: controlHandler("pause"),
  });
  kit.route({
    method: "get",
    url: "/api/v1/settings/scheduled-tasks",
    access: "admin",
    handler: async () => ({ data: await taskService().settings() }),
  });
  kit.route({
    method: "put",
    url: "/api/v1/settings/scheduled-tasks",
    access: "sensitive",
    audit: { action: "scheduled-task.settings", targetType: "settings" },
    handler: async (request) => {
      const input = taskSettingsSchema.parse(request.body);
      return { data: await taskService().configure(input) };
    },
  });
}
