-- Allow multiple sequential administrator re-runs / retries of the same execution
-- while still enforcing at most one active in-flight recovery execution concurrently.
DROP INDEX IF EXISTS workflow_executions_retry_of_unique_idx;

CREATE UNIQUE INDEX workflow_executions_active_retry_of_unique_idx
  ON workflow_executions (retry_of_execution_id)
  WHERE retry_of_execution_id IS NOT NULL
    AND status IN ('created', 'running', 'retrying');

CREATE INDEX IF NOT EXISTS workflow_executions_retry_of_lookup_idx
  ON workflow_executions (retry_of_execution_id, created_at DESC)
  WHERE retry_of_execution_id IS NOT NULL;
