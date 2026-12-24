import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";
import { boundedSnapshotProjection } from "@t3tools/shared/orchestrationV2BoundedSnapshot";

import {
  applyOrchestrationV2ProjectionEvent,
  applyOrchestrationV2ThreadTextDelta,
} from "../src/state/orchestrationV2Projection.ts";

interface ThreadStreamState {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly sequence: number;
  /** Set while the snapshot is a window of a longer history. */
  readonly partial: { readonly latestLocalTurnOrdinal: number | null } | null;
}

export const initialThreadStreamState: ThreadStreamState = {
  projection: null,
  sequence: 0,
  partial: null,
};

/** Folds a thread stream the way EnvironmentThreadState does, without a connection. */
export function applyThreadStreamItem(
  state: ThreadStreamState,
  item: OrchestrationV2ThreadStreamItem,
): ThreadStreamState {
  if (item.kind === "snapshot") {
    return {
      projection: boundedSnapshotProjection(item),
      sequence: item.snapshotSequence,
      partial:
        item.hasMoreHistory === true || (item.historyCursor ?? null) !== null
          ? { latestLocalTurnOrdinal: item.latestLocalTurnOrdinal ?? null }
          : null,
    };
  }
  if (item.kind === "synchronized" || item.sequence <= state.sequence) return state;
  if (item.kind === "unknown-event") return { ...state, sequence: item.sequence };
  if (item.kind === "text-delta") {
    const projection = applyOrchestrationV2ThreadTextDelta(
      state.projection,
      item,
      state.partial === null ? undefined : { partialTimeline: true, ...state.partial },
    );
    if (projection === null) return state;
    return {
      ...state,
      projection,
      sequence: item.sequence,
    };
  }
  const projection =
    applyOrchestrationV2ProjectionEvent(
      state.projection,
      item.event,
      state.partial === null ? undefined : { partialTimeline: true, ...state.partial },
    ) ?? state.projection;
  const turnItem = item.event.type === "turn-item.updated" ? item.event.payload : null;
  const watermark = state.partial?.latestLocalTurnOrdinal ?? null;
  return {
    ...state,
    projection,
    sequence: item.sequence,
    partial:
      state.partial !== null &&
      turnItem !== null &&
      (watermark === null || turnItem.ordinal > watermark)
        ? { latestLocalTurnOrdinal: turnItem.ordinal }
        : state.partial,
  };
}
