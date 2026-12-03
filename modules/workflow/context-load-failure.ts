// Only these known driver/SQLSTATE codes may be persisted. Never copy the
// database message, detail, SQL, parameters or connection string into diagnostics.
const transientFailures: Readonly<Record<string, string>> = {
  "40P01": "读取聊天上下文时发生数据库死锁。",
  "40001": "读取聊天上下文时发生数据库并发事务冲突。",
  "55P03": "读取聊天上下文时未能取得数据库锁。",
  "57014": "读取聊天上下文时数据库查询超时或被取消。",
  "08000": "读取聊天上下文时数据库连接中断。",
  "08003": "读取聊天上下文时数据库连接不可用。",
  "08006": "读取聊天上下文时数据库连接失败。",
  "57P01": "读取聊天上下文时数据库正在关闭或重启。",
  "57P02": "读取聊天上下文时数据库异常关闭。",
  "57P03": "读取聊天上下文时数据库暂未就绪。",
  ECONNRESET: "读取聊天上下文时数据库连接被重置。",
  ECONNREFUSED: "读取聊天上下文时数据库拒绝连接。",
  ETIMEDOUT: "读取聊天上下文时数据库连接超时。",
};

export const contextLoadRetryPolicy = { maxAttempts: 3, initialDelayMs: 200 };

export function contextLoadFailure(error: unknown) {
  const code =
    error !== null && typeof error === "object" && "code" in error
      ? error.code
      : null;
  const known =
    typeof code === "string" && Object.hasOwn(transientFailures, code);
  return {
    databaseCode: known ? code : null,
    reason: known
      ? transientFailures[code]!
      : "读取聊天上下文失败，未记录可识别的瞬时数据库错误。",
    retryable: known,
    maxAttempts: known ? contextLoadRetryPolicy.maxAttempts : 1,
  };
}
