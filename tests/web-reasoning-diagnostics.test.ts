import { describe, expect, it } from "vitest";
import { reasoningTextLabel } from "../apps/web/src/utils/reasoning-diagnostics.js";

describe("reasoning text diagnostics", () => {
  it.each([null, undefined])(
    "does not turn missing measurements into zero (%s)",
    (value) => {
      expect(reasoningTextLabel(value)).toBe("未提供或未统计");
    },
  );

  it("does not interpret historical zero as absence of reasoning", () => {
    expect(reasoningTextLabel(0)).toBe("0 字符（空字段或历史未统计）");
  });

  it("shows measured text characters", () => {
    expect(reasoningTextLabel(42)).toBe("42 字符");
  });
});
