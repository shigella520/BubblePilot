import type { RoleMemoryRepository } from "./role-memory-repository.js";
import type { RoleMemoryService } from "./role-memory-service.js";

export interface RoleMemorySchedulerOptions {
  intervalMs?: number;
  timeZone?: string;
  onError?: (error: unknown) => void;
}

function currentLocalHour(now: Date, timeZone?: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    hourCycle: "h23",
    ...(timeZone ? { timeZone } : {}),
  });
  const parsed = Number(formatter.format(now));
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23
    ? parsed
    : now.getHours();
}

/**
 * In-process background reflection scheduler. Runs periodic non-overlapping
 * sweeps for idle chat reflections, hot-chat burst staging, and daily bot
 * reflections. Interface-isolated for future external worker extraction.
 */
export class RoleMemoryScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(
    private readonly repository: Pick<
      RoleMemoryRepository,
      "findDueChatReflections" | "findDueBotReflections"
    >,
    private readonly service: Pick<
      RoleMemoryService,
      "reflectChat" | "reflectBot"
    >,
    private readonly options: RoleMemorySchedulerOptions = {},
  ) {}

  start(): void {
    if (this.timer !== null) return;
    this.stopped = false;
    const intervalMs = this.options.intervalMs ?? 60_000;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(now = new Date()): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      const dueChats = await this.repository.findDueChatReflections(now);
      for (const candidate of dueChats) {
        if (this.stopped) return;
        await this.service.reflectChat(
          candidate.workflowId,
          candidate.chatId,
          candidate.triggerKind,
        );
      }
      const hour = currentLocalHour(now, this.options.timeZone);
      const dueBots = await this.repository.findDueBotReflections(now, hour);
      for (const workflowId of dueBots) {
        if (this.stopped) return;
        await this.service.reflectBot(workflowId, "daily_schedule");
      }
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.running = false;
    }
  }
}
