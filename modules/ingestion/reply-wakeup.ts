export type ReplyWakeStatus =
  | "resolved"
  | "unmatched"
  | "ambiguous"
  | "unavailable"
  | "from-me"
  | "no-reference"
  | "lookup-error";

export interface ReplyWakeSnapshot {
  status: ReplyWakeStatus | "legacy";
  workflowId: string | null;
  decision?: ReplyWakeDecision | null;
  triggerId?: string | null;
  workflowRevision?: number | null;
}

export type ReplyWakeDecision =
  "ordinary" | "reply" | "blocked" | "not-applicable";

export type MessageMatchSource = "ordinary" | "reply";

export interface ReplyWakeChoice {
  decision: ReplyWakeDecision;
  triggerId: string | null;
  workflowRevision: number | null;
}
