import { describe, expect, it } from "vite-plus/test";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { deriveThreadSubagentsOverview, resolveSubagentStopTarget } from "./threadSubagents.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);

function subagent(
  overrides: Omit<Partial<OrchestrationV2Subagent>, "id"> & { readonly id: string },
): OrchestrationV2Subagent {
  const { id, ...rest } = overrides;
  return {
    id: NodeId.make(id),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    parentNodeId: NodeId.make("node-1"),
    origin: "app_owned",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: ThreadId.make("thread-child"),
    nativeTaskRef: null,
    prompt: "Do the thing",
    title: "Worker",
    model: "gpt-5.4",
    status: "running",
    result: null,
    startedAt: at("2026-06-20T00:00:00.000Z"),
    completedAt: null,
    updatedAt: at("2026-06-20T00:00:01.000Z"),
    ...rest,
  };
}

const run = (
  id: string,
  status: "queued" | "running" | "completed" | "cancelled" | "rolled_back",
  overrides: { readonly ordinal?: number; readonly started?: boolean } = {},
) =>
  ({
    id: RunId.make(id),
    status,
    ordinal: overrides.ordinal ?? Number(id.slice("run-".length)),
    startedAt: overrides.started === false ? null : at("2026-06-20T00:00:00.000Z"),
  }) as never;

const stopAgent = {
  id: NodeId.make("agent"),
  threadId: ThreadId.make("parent"),
  childThreadId: ThreadId.make("child"),
  status: "running" as const,
  origin: "app_owned" as const,
  driver: ProviderDriverKind.make("codex"),
  runId: RunId.make("run"),
  nativeTaskRef: null,
};

describe("resolveSubagentStopTarget", () => {
  it.each(["pending", "running", "waiting"] as const)(
    "stops the parent task and child of an app-owned %s agent",
    (status) => {
      expect(resolveSubagentStopTarget({ ...stopAgent, status })).toEqual({
        kind: "subagent",
        input: { threadId: stopAgent.threadId, subagentId: stopAgent.id },
      });
      expect(resolveSubagentStopTarget({ ...stopAgent, status, childThreadId: null })).toBeNull();
    },
  );

  it.each(["idle", "completed", "failed", "cancelled", "interrupted"] as const)(
    "offers no Stop for a %s agent",
    (status) => {
      expect(resolveSubagentStopTarget({ ...stopAgent, status })).toBeNull();
    },
  );

  const native = {
    ...stopAgent,
    origin: "provider_native" as const,
    driver: ProviderDriverKind.make("claudeAgent"),
    childThreadId: null,
    nativeTaskRef: {
      driver: ProviderDriverKind.make("claudeAgent"),
      strength: "strong" as const,
      nativeId: "native-task",
    },
  };

  it("targets a supported native task without interrupting its parent run", () => {
    expect(resolveSubagentStopTarget(native)).toEqual({
      kind: "subagent",
      input: { threadId: native.threadId, subagentId: native.id },
    });
  });

  it("hides native Stop when the task cannot be identified or stopped", () => {
    expect(resolveSubagentStopTarget({ ...native, nativeTaskRef: null })).toBeNull();
    expect(
      resolveSubagentStopTarget({
        ...native,
        nativeTaskRef: { ...native.nativeTaskRef, strength: "weak" },
      }),
    ).toBeNull();
    expect(
      resolveSubagentStopTarget({
        ...native,
        nativeTaskRef: { ...native.nativeTaskRef, nativeId: null },
      }),
    ).toBeNull();
    expect(resolveSubagentStopTarget({ ...native, runId: null })).toBeNull();
    expect(resolveSubagentStopTarget({ ...native, status: "completed" })).toBeNull();
    expect(
      resolveSubagentStopTarget({ ...native, driver: ProviderDriverKind.make("codex") }),
    ).toBeNull();
  });

  it("stops the whole workflow through its own command", () => {
    const workflow = { name: "Review", phases: [], agents: [] };
    expect(resolveSubagentStopTarget({ ...native, workflow })).toEqual({
      kind: "workflow",
      input: { threadId: native.threadId, subagentId: native.id },
    });
    expect(resolveSubagentStopTarget({ ...native, workflow, status: "waiting" })).toBeNull();
    expect(resolveSubagentStopTarget({ ...stopAgent, workflow })).toBeNull();
    expect(resolveSubagentStopTarget({ ...native, workflow, nativeTaskRef: null })).toBeNull();
    expect(
      resolveSubagentStopTarget({
        ...native,
        workflow,
        nativeTaskRef: { ...native.nativeTaskRef, nativeId: "" },
      }),
    ).toBeNull();
  });
});

describe("deriveThreadSubagentsOverview", () => {
  const parentId = ThreadId.make("thread-1");

  it("materializes only active and focus-turn rows when includeEarlier is false while preserving exact counts", () => {
    const runs = [run("run-1", "completed"), run("run-2", "running")];
    const subagents: OrchestrationV2Subagent[] = [];
    for (let i = 0; i < 40; i += 1) {
      subagents.push(
        subagent({
          id: `old-${i}`,
          runId: RunId.make("run-1"),
          childThreadId: ThreadId.make(`child-old-${i}`),
          status: "completed",
          startedAt: at(`2026-06-20T00:${String(i).padStart(2, "0")}:00.000Z`),
          completedAt: at(`2026-06-20T00:${String(i).padStart(2, "0")}:30.000Z`),
          updatedAt: at(`2026-06-20T00:${String(i).padStart(2, "0")}:30.000Z`),
        }),
      );
    }
    subagents.push(
      subagent({
        id: "live-1",
        runId: RunId.make("run-2"),
        childThreadId: ThreadId.make("child-live-1"),
        status: "running",
        startedAt: at("2026-06-20T01:00:00.000Z"),
        updatedAt: at("2026-06-20T01:00:05.000Z"),
      }),
      subagent({
        id: "recent-done",
        runId: RunId.make("run-2"),
        childThreadId: ThreadId.make("child-recent-done"),
        status: "completed",
        startedAt: at("2026-06-20T01:00:01.000Z"),
        completedAt: at("2026-06-20T01:00:04.000Z"),
        updatedAt: at("2026-06-20T01:00:04.000Z"),
      }),
    );

    const focused = deriveThreadSubagentsOverview({
      currentThreadId: parentId,
      projection: { runs, subagents },
      shells: [],
      includeEarlier: false,
    });
    expect(focused.primaryRows.map((row) => row.childThreadId)).toEqual([
      "child-live-1",
      "child-recent-done",
    ]);
    expect(focused.earlierRows).toEqual([]);
    expect(focused.rows).toHaveLength(2);
    expect(focused.earlierCount).toBe(40);
    expect(focused.remainingEarlierCount).toBe(40);
    expect(focused.totalCount).toBe(42);
    expect(focused.liveCount).toBe(1);
    expect(focused.settledCount).toBe(41);

    const paged = deriveThreadSubagentsOverview({
      currentThreadId: parentId,
      projection: { runs, subagents },
      shells: [],
      includeEarlier: true,
      earlierLimit: 10,
    });
    expect(paged.primaryRows).toHaveLength(2);
    expect(paged.earlierRows).toHaveLength(10);
    expect(paged.earlierCount).toBe(40);
    expect(paged.remainingEarlierCount).toBe(30);
    expect(paged.totalCount).toBe(42);
  });

  it("keeps a settled earlier-turn ancestor in primaryRows when a nested grandchild is active", () => {
    const oldChildId = ThreadId.make("child-old");
    const liveGrandchildId = ThreadId.make("grandchild-live");
    const runs = [run("run-1", "completed"), run("run-2", "running")];
    const subagents = [
      subagent({
        id: "old-parent",
        runId: RunId.make("run-1"),
        childThreadId: oldChildId,
        status: "completed",
      }),
      subagent({
        id: "current-worker",
        runId: RunId.make("run-2"),
        childThreadId: ThreadId.make("child-current"),
        status: "running",
        startedAt: at("2026-06-20T01:00:00.000Z"),
        updatedAt: at("2026-06-20T01:00:05.000Z"),
      }),
    ];
    const shells = [
      {
        id: oldChildId,
        status: "idle",
        activityRunStatus: null,
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
        },
        updatedAt: at("2026-06-20T00:00:10.000Z"),
        createdAt: at("2026-06-20T00:00:00.000Z"),
      },
      {
        id: liveGrandchildId,
        status: "running",
        activityRunStatus: "running",
        lineage: {
          rootThreadId: parentId,
          parentThreadId: oldChildId,
          relationshipToParent: "subagent",
        },
        updatedAt: at("2026-06-20T01:00:10.000Z"),
        createdAt: at("2026-06-20T01:00:00.000Z"),
      },
    ] as unknown as ReadonlyArray<OrchestrationV2ThreadShell>;

    const overview = deriveThreadSubagentsOverview({
      currentThreadId: parentId,
      projection: { runs, subagents },
      shells,
      includeEarlier: false,
    });
    expect(overview.primaryRows.map((row) => row.childThreadId)).toEqual([
      "child-current",
      oldChildId,
      liveGrandchildId,
    ]);
    expect(overview.earlierCount).toBe(0);
  });

  it("matches statuses, counts, and workflow member descendants whether earlier history is collapsed or expanded", () => {
    const staleChildId = ThreadId.make("child-stale-failed");
    const workflowMemberId = ThreadId.make("wf-member-1");
    const workflowDescendantId = ThreadId.make("wf-member-descendant");
    const runs = [run("run-1", "completed"), run("run-2", "running")];
    const subagents = [
      subagent({
        id: "old-stale-failed",
        runId: RunId.make("run-1"),
        childThreadId: staleChildId,
        status: "failed",
        startedAt: at("2026-06-20T00:00:00.000Z"),
        completedAt: at("2026-06-20T00:00:05.000Z"),
        updatedAt: at("2026-06-20T00:00:05.000Z"),
      }),
      subagent({
        id: "old-workflow",
        runId: RunId.make("run-1"),
        childThreadId: null,
        status: "completed",
        workflow: {
          phases: [],
          agents: [
            {
              id: "member-1",
              childThreadId: workflowMemberId,
              title: "Phase worker",
              status: "completed",
            } as never,
          ],
        },
        startedAt: at("2026-06-20T00:01:00.000Z"),
        completedAt: at("2026-06-20T00:01:10.000Z"),
        updatedAt: at("2026-06-20T00:01:10.000Z"),
      }),
      subagent({
        id: "current-worker",
        runId: RunId.make("run-2"),
        childThreadId: ThreadId.make("child-current"),
        status: "running",
        startedAt: at("2026-06-20T01:00:00.000Z"),
        updatedAt: at("2026-06-20T01:00:05.000Z"),
      }),
    ];
    const shells = [
      {
        id: staleChildId,
        status: "idle",
        activityRunStatus: "completed",
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
        },
        updatedAt: at("2026-06-20T00:00:20.000Z"),
        createdAt: at("2026-06-20T00:00:00.000Z"),
      },
      {
        id: workflowDescendantId,
        status: "idle",
        activityRunStatus: "completed",
        lineage: {
          rootThreadId: parentId,
          parentThreadId: workflowMemberId,
          relationshipToParent: "subagent",
        },
        updatedAt: at("2026-06-20T00:01:08.000Z"),
        createdAt: at("2026-06-20T00:01:02.000Z"),
      },
    ] as unknown as ReadonlyArray<OrchestrationV2ThreadShell>;

    const collapsed = deriveThreadSubagentsOverview({
      currentThreadId: parentId,
      projection: { runs, subagents },
      shells,
      includeEarlier: false,
    });
    const expanded = deriveThreadSubagentsOverview({
      currentThreadId: parentId,
      projection: { runs, subagents },
      shells,
      includeEarlier: true,
    });

    expect(collapsed.totalCount).toBe(expanded.totalCount);
    expect(collapsed.liveCount).toBe(expanded.liveCount);
    expect(collapsed.settledCount).toBe(expanded.settledCount);
    expect(collapsed.earlierCount).toBe(expanded.earlierCount);
    expect([...collapsed.statuses].sort()).toEqual([...expanded.statuses].sort());
    expect(collapsed.totalCount).toBe(4);
    expect(collapsed.settledCount).toBe(3);
  });

  it("focuses the latest started turn that actually launched agents when a newer turn had none", () => {
    const runs = [run("run-1", "completed"), run("run-2", "completed"), run("run-3", "completed")];
    const subagents = [
      subagent({
        id: "turn1-late-finish",
        runId: RunId.make("run-1"),
        childThreadId: ThreadId.make("child-turn-1"),
        status: "completed",
        startedAt: at("2026-06-20T00:00:00.000Z"),
        completedAt: at("2026-06-20T02:00:00.000Z"),
        updatedAt: at("2026-06-20T02:00:00.000Z"),
      }),
      subagent({
        id: "turn2-agent",
        runId: RunId.make("run-2"),
        childThreadId: ThreadId.make("child-turn-2"),
        status: "completed",
        startedAt: at("2026-06-20T01:00:00.000Z"),
        completedAt: at("2026-06-20T01:01:00.000Z"),
        updatedAt: at("2026-06-20T01:01:00.000Z"),
      }),
    ];

    const overview = deriveThreadSubagentsOverview({
      currentThreadId: parentId,
      projection: { runs, subagents },
      shells: [],
      includeEarlier: false,
    });
    expect(overview.primaryRows.map((row) => row.childThreadId)).toEqual(["child-turn-2"]);
    expect(overview.earlierCount).toBe(1);
  });
});
