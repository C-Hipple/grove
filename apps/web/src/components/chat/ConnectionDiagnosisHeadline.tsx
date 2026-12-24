import { useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  presentConnectionDiagnosis,
} from "@t3tools/client-runtime/connection";
import { AsyncResult } from "effect/reactivity";
import { useMessages } from "gt-react";

import { APP_VERSION } from "~/branding";
import { environmentCatalog } from "~/connection/catalog";
import type { EnvironmentPresentation } from "~/state/environments";

/**
 * What failed on the way to an environment, or nothing while it is connected, off, or has not
 * failed. Reads the supervisor state itself so the banner does not re-render on every attempt.
 */
export function ConnectionDiagnosisHeadline({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const m = useMessages();
  const state = AsyncResult.getOrElse(
    useAtomValue(environmentCatalog.stateAtom(environment.environmentId)),
    () => AVAILABLE_CONNECTION_STATE,
  );
  const phase = environment.connection.phase;
  if (!environment.entry.enabled || phase === "connected" || phase === "unsupported") return null;
  return (
    presentConnectionDiagnosis(
      {
        hostLabel: environment.label,
        state,
        clientVersion: APP_VERSION,
        serverVersion: environment.serverConfig?.environment.serverVersion,
      },
      m,
    )?.headline ?? null
  );
}
