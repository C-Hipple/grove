import {
  isProviderNativeSubagentThread,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";

/**
 * Turn items that can start or end a subagent's user-only wait: its secret card or a user
 * message. Filters that drop subagent transcript updates must keep these, or the parent's
 * "Input needed" never appears or never clears.
 */
export const turnItemCanChangeUserWait = (item: { readonly type: string }) =>
  item.type === "secret_request" || item.type === "user_message";

/**
 * What a T3 subagent or side chat waits on the user for, keyed so each wait alerts once. The
 * coordinator answers child questions, but not user-only cards. A wait only the user can end
 * has no card and outlives the run, so it skips the live-run gate; it is all a side chat sends.
 */
export function subagentUserWait(
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "activityRunStatus"
    | "creationSource"
    | "lineage"
    | "pendingBackgroundTasks"
    | "pendingRuntimeRequest"
  >,
): { readonly id: string; readonly waitsForInput: boolean } | null {
  const subagent =
    thread.lineage.relationshipToParent === "subagent" && !isProviderNativeSubagentThread(thread);
  if (!subagent && thread.lineage.sideChat !== true) return null;
  const request = thread.pendingRuntimeRequest;
  if (
    subagent &&
    request !== null &&
    request.kind !== "auth_refresh" &&
    (request.kind !== "user_input" || request.userOnly === true) &&
    // The activity run stays set when a follow-up is queued behind a blocked run.
    // A question still asks the user after the run that posted it ends.
    (thread.activityRunStatus != null || request.kind === "user_input")
  ) {
    return { id: request.id, waitsForInput: request.kind === "user_input" };
  }
  // The newest mark wins, ties by task id, so roster order never changes the wait. The mark time
  // is in the id so a re-mark alerts again; undated marks keep their older id.
  let task: { readonly taskId: string; readonly at: string } | null = null;
  for (const candidate of thread.pendingBackgroundTasks ?? []) {
    if (candidate.needsUserAction !== true) continue;
    const at = candidate.needsUserActionAt ?? "";
    if (task === null || at > task.at || (at === task.at && candidate.taskId > task.taskId)) {
      task = { taskId: candidate.taskId, at };
    }
  }
  if (task === null) return null;
  return {
    id: task.at === "" ? `background:${task.taskId}` : `background:${task.taskId}@${task.at}`,
    waitsForInput: true,
  };
}
