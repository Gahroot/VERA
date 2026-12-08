import { describe, expect, it } from "vitest";
import {
  AgentLoopGuard,
  FINAL_TURN_NOTICE,
  LOOP_GUARD_NUDGE,
  LOOP_GUARD_STOP,
  toolCallSignature,
} from "./loop-guard.js";

let nextCallId = 0;

function call(
  guard: AgentLoopGuard,
  name: string,
  args: Record<string, unknown>,
  result: string,
  isError = false,
): void {
  nextCallId += 1;
  const id = `call-${nextCallId}`;
  guard.recordToolStart(id, name, args);
  guard.recordToolEnd(id, result, isError);
}

function steeringText(guard: AgentLoopGuard): string[] {
  return guard.takeSteering().map((message) => String(message.content));
}

describe("toolCallSignature", () => {
  it("is independent of argument key order", () => {
    expect(toolCallSignature("read_facts", { b: 1, a: { d: 2, c: 3 } })).toBe(
      toolCallSignature("read_facts", { a: { c: 3, d: 2 }, b: 1 }),
    );
  });
});

describe("AgentLoopGuard", () => {
  it.each([
    {
      name: "identical call returning the same result three times",
      calls: [
        ["lookup_entity", { q: "Fairbanks" }, "none", false],
        ["lookup_entity", { q: "Fairbanks" }, "none", false],
        ["lookup_entity", { q: "Fairbanks" }, "none", false],
      ],
    },
    {
      name: "three consecutive failures",
      calls: [
        ["read_facts", { p: 1 }, "failed", true],
        ["read_facts", { p: 2 }, "failed", true],
        ["aggregate", { p: 3 }, "failed", true],
      ],
    },
  ] as const)("nudges on $name", ({ calls }) => {
    const guard = new AgentLoopGuard({ maxTurns: 10, maxTurnExtensions: 1 });

    for (const [name, args, result, isError] of calls) call(guard, name, args, result, isError);

    expect(steeringText(guard)).toEqual([LOOP_GUARD_NUDGE]);
    expect(steeringText(guard)).toEqual([]);
  });

  it("treats a changed result or a success as progress", () => {
    const guard = new AgentLoopGuard({ maxTurns: 10, maxTurnExtensions: 1 });

    call(guard, "read_facts", { cursor: "a" }, "page-1");
    call(guard, "read_facts", { cursor: "a" }, "page-2");
    call(guard, "read_facts", { cursor: "a" }, "page-3");
    call(guard, "aggregate", {}, "failed", true);
    call(guard, "aggregate", {}, "failed", true);
    call(guard, "aggregate", { fixed: true }, "ok");

    expect(steeringText(guard)).toEqual([]);
    expect(guard.shouldExtendTurnBudget()).toBe(true);
  });

  it("detects an A/B cycle that produces nothing new", () => {
    const guard = new AgentLoopGuard({ maxTurns: 40, maxTurnExtensions: 1 });

    for (let index = 0; index < 5; index += 1) {
      call(guard, "list_predicates", { q: "rent" }, "[]");
      call(guard, "lookup_entity", { q: "rent" }, "[]");
    }

    expect(steeringText(guard)).toEqual([LOOP_GUARD_NUDGE]);
  });

  it("escalates once to a stop notice on fresh evidence, then stays silent", () => {
    const guard = new AgentLoopGuard({ maxTurns: 40, maxTurnExtensions: 1 });
    const failThrice = (): void => {
      for (let index = 0; index < 3; index += 1) call(guard, "read", { index }, "x", true);
    };

    failThrice();
    expect(steeringText(guard)).toEqual([LOOP_GUARD_NUDGE]);
    failThrice();
    expect(steeringText(guard)).toEqual([LOOP_GUARD_STOP]);
    failThrice();
    expect(steeringText(guard)).toEqual([]);
    expect(guard.shouldExtendTurnBudget()).toBe(false);
  });

  it("never echoes tool names, arguments or results into steering", () => {
    const guard = new AgentLoopGuard({ maxTurns: 10, maxTurnExtensions: 1 });

    for (let index = 0; index < 3; index += 1) {
      call(guard, "secret_tool", { tenant: "acme-secret" }, "balance 123456", true);
    }

    const text = steeringText(guard).join("\n");
    expect(text).not.toMatch(/secret_tool|acme-secret|123456/u);
  });

  it("refuses an extension when stuck, over budget, or mostly failing", () => {
    const stuck = new AgentLoopGuard({ maxTurns: 4, maxTurnExtensions: 2 });
    for (let index = 0; index < 3; index += 1) call(stuck, "read", {}, "same");
    expect(stuck.shouldExtendTurnBudget()).toBe(false);

    const failing = new AgentLoopGuard({ maxTurns: 4, maxTurnExtensions: 2 });
    call(failing, "read", { a: 1 }, "x", true);
    call(failing, "read", { a: 2 }, "ok");
    call(failing, "read", { a: 3 }, "x", true);
    call(failing, "read", { a: 4 }, "ok2");
    call(failing, "read", { a: 5 }, "x", true);
    expect(failing.shouldExtendTurnBudget()).toBe(false);

    const disabled = new AgentLoopGuard({ maxTurns: 4, maxTurnExtensions: 0 });
    expect(disabled.shouldExtendTurnBudget()).toBe(false);

    const progressing = new AgentLoopGuard({ maxTurns: 4, maxTurnExtensions: 1 });
    call(progressing, "read", { a: 1 }, "one");
    expect(progressing.shouldExtendTurnBudget()).toBe(true);
    expect(progressing.shouldExtendTurnBudget()).toBe(false);
  });

  it("announces the final turn once, only after a tool turn and only when no extension remains", () => {
    const guard = new AgentLoopGuard({ maxTurns: 3, maxTurnExtensions: 1 });

    guard.recordTurnEnd(2, "tool_use");
    expect(steeringText(guard)).toEqual([]);

    expect(guard.shouldExtendTurnBudget()).toBe(true);
    guard.recordTurnEnd(4, "end_turn");
    expect(steeringText(guard)).toEqual([]);
    guard.recordTurnEnd(5, "tool_use");
    expect(steeringText(guard)).toEqual([FINAL_TURN_NOTICE]);
    expect(steeringText(guard)).toEqual([]);
  });
});

describe("AgentLoopGuard soft cap", () => {
  function capped(clock: { ms: number }, maxToolCalls = 60, maxElapsedMs = 150_000) {
    return new AgentLoopGuard({
      maxTurns: 300,
      maxTurnExtensions: 1,
      softCap: { maxElapsedMs, maxToolCalls, now: () => clock.ms },
    });
  }

  it("sends the final-turn notice once after the tool-call cap", () => {
    const clock = { ms: 0 };
    const guard = capped(clock, 3);
    call(guard, "search_documents", { q: "a" }, "r1");
    call(guard, "search_documents", { q: "b" }, "r2");
    expect(steeringText(guard)).toEqual([]);
    call(guard, "search_documents", { q: "c" }, "r3");
    expect(steeringText(guard)).toEqual([FINAL_TURN_NOTICE]);
    call(guard, "search_documents", { q: "d" }, "r4");
    expect(steeringText(guard)).toEqual([]);
    expect(guard.shouldExtendTurnBudget()).toBe(false);
  });

  it("sends the final-turn notice after the elapsed-time cap", () => {
    const clock = { ms: 1_000 };
    const guard = capped(clock);
    call(guard, "list_documents", { q: "a" }, "r1");
    clock.ms += 149_999;
    expect(steeringText(guard)).toEqual([]);
    clock.ms += 1;
    expect(steeringText(guard)).toEqual([FINAL_TURN_NOTICE]);
  });

  it("is off without a soft cap", () => {
    const guard = new AgentLoopGuard({ maxTurns: 300, maxTurnExtensions: 1 });
    for (let index = 0; index < 100; index += 1) call(guard, "t", { index }, `r${index}`);
    expect(guard.softCapReached()).toBe(false);
    expect(steeringText(guard)).toEqual([]);
  });
});
