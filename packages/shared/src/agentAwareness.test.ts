import { describe, expect, it } from "@effect/vitest";

import type { OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import { RuntimeRequestId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { subagentUserWait } from "./agentAwareness.ts";

describe("subagentUserWait", () => {
  const updatedAt = DateTime.makeUnsafe("2026-05-22T12:00:00.000Z");
  const v2Thread = (
    overrides: Partial<
      Pick<
        OrchestrationV2ThreadShell,
        | "activityRunStatus"
        | "status"
        | "pendingBackgroundTasks"
        | "pendingRuntimeRequest"
        | "lineage"
      >
    > = {},
  ) => ({
    lineage: {
      rootThreadId: "thread-2" as ThreadId,
      parentThreadId: null,
      relationshipToParent: null,
    },
    status: "running" as const,
    pendingRuntimeRequest: null,
    updatedAt,
    ...overrides,
  });

  it("lets a side chat's wait on the user reach its parent, but not its own cards", () => {
    const sideChat = (overrides: Parameters<typeof v2Thread>[0]) =>
      subagentUserWait({
        creationSource: "web",
        ...v2Thread({
          lineage: {
            rootThreadId: "parent" as ThreadId,
            parentThreadId: "parent" as ThreadId,
            relationshipToParent: "fork",
            sideChat: true,
          },
          ...overrides,
        }),
      });
    expect(
      sideChat({
        status: "completed",
        pendingBackgroundTasks: [
          { taskId: "login", kind: "command", awaited: true, needsUserAction: true },
        ],
      }),
    ).toEqual({ id: "background:login", waitsForInput: true });
    expect(
      sideChat({
        activityRunStatus: "running",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("side-chat-approval"),
          kind: "command",
          createdAt: updatedAt,
          blocking: true,
        },
      }),
    ).toBeNull();
  });

  it("keeps a subagent's user-only question waiting after its run ends", () => {
    const finishedChild = (userOnly: boolean) =>
      subagentUserWait({
        creationSource: "mcp",
        ...v2Thread({
          status: "completed",
          activityRunStatus: null,
          lineage: {
            rootThreadId: "parent" as ThreadId,
            parentThreadId: "parent" as ThreadId,
            relationshipToParent: "subagent",
          },
          pendingRuntimeRequest: {
            id: RuntimeRequestId.make("request-user-only"),
            kind: "user_input",
            createdAt: updatedAt,
            userOnly,
          },
        }),
      });
    expect(finishedChild(true)).toEqual({ id: "request-user-only", waitsForInput: true });
    // An ordinary question from a finished subagent still does not reach the user.
    expect(finishedChild(false)).toBeNull();
  });
});
