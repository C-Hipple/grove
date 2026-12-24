import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  managedCapabilityDenial,
  managedRuntimeModeDenial,
} from "@t3tools/client-runtime/contract-labels";
import { environmentMcpUrl } from "@t3tools/client-runtime/connection";
import {
  AuthAccessWriteScope,
  AuthMcpClientAccess,
  type EnvironmentId,
  mcpClientScopes,
  sessionGrantsScope,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { CheckIcon, CopyIcon } from "lucide-react";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { namedClipboardTarget, useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useNowSecond } from "~/hooks/useNowSecond";
import { readLocalApi } from "~/localApi";
import { authEnvironment } from "~/state/auth";
import type { EnvironmentPresentation } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentScope, useEnvironmentSessionState } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { CommandBlock } from "../CommandBlock";
import { AccessOption, accessConfig } from "../auth/ConnectAgentSurface";
import { useAccessEnvironment } from "../settings/useAccessEnvironment";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup, WizardSteps } from "../ui/wizard";
import { MCP_APPS, type McpApp, OTHER_MCP_APP_STEPS } from "./mcpApps";
import { closeUseInAnotherApp } from "./useInAnotherAppDialogStore";

export function UseInAnotherAppDialog({ requested }: { readonly requested: EnvironmentId | null }) {
  const { environment, label } = useAccessEnvironment(requested);
  const gt = useGT();
  const title = `${gt`Use T3 Code in another app (MCP)`} · ${label ?? "T3 Code"}`;
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeUseInAnotherApp())}>
      <WizardPopup>
        {environment !== null ? (
          <Wizard key={environment.environmentId} environment={environment} title={title} />
        ) : (
          <>
            <WizardHeader title={title} />
            <WizardPanel>
              <GateMessage title={gt`Connect to an environment first.`} />
            </WizardPanel>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}

const STEPS = [
  msg({ context: "wizard step: choose the app" })`App`,
  msg({ context: "wizard step: choose the access level" })`Access`,
  msg({ context: "wizard step: connect the app" })`Connect`,
] as const;
type Step = 0 | 1 | 2;
type Choice = McpApp | "other";

function Wizard({
  environment,
  title,
}: {
  readonly environment: EnvironmentPresentation;
  readonly title: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const connected = environment.connection.phase === "connected";
  const mcpUrl = connected ? environmentMcpUrl(environment.entry) : null;
  const levels = useGrantableLevels(environment);
  const [step, setStep] = useState<Step>(0);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [picked, setPicked] = useState<AuthMcpClientAccess | null>(null);
  const access = picked ?? DEFAULT_LEVELS.find((level) => levels.get(level) === undefined) ?? null;
  const next = () => setStep(step === 0 ? 1 : 2);
  const levelsHeading =
    choice === null || choice === "other"
      ? gt`What can the app do?`
      : gt`What can ${{ app: choice.name }} do?`;
  return (
    <>
      <WizardHeader title={title}>
        {mcpUrl !== null ? (
          <WizardSteps
            steps={STEPS.map((label) => m(label))}
            currentStep={step}
            isStepDisabled={(index) => index > step}
            onStepChange={(index) => setStep(index as Step)}
          />
        ) : null}
      </WizardHeader>
      <WizardPanel>
        {mcpUrl === null ? (
          <GateMessage
            title={
              connected
                ? gt`Apps cannot sign in to ${{ environment: environment.label }}`
                : gt`Connect to ${{ environment: environment.label }} first.`
            }
            lines={
              connected
                ? [
                    gt`Apps only sign in over localhost, and this environment is at another address.`,
                  ]
                : []
            }
          />
        ) : step === 0 ? (
          <AppStep choice={choice} onChoose={setChoice} />
        ) : step === 1 ? (
          <section className="space-y-3">
            <h3 className="text-sm font-medium">{levelsHeading}</h3>
            <RadioGroup
              aria-label={levelsHeading}
              value={access}
              onValueChange={(value) => setPicked(value as AuthMcpClientAccess)}
            >
              {AuthMcpClientAccess.literals.map((level) => (
                <AccessOption
                  key={level}
                  access={level}
                  selected={level === access}
                  disabledReason={levels.get(level)}
                  description={
                    level === "full-access"
                      ? gt`Runs commands and edits files without asking`
                      : null
                  }
                />
              ))}
            </RadioGroup>
          </section>
        ) : choice !== null && access !== null ? (
          <ConnectStep environment={environment} mcpUrl={mcpUrl} choice={choice} access={access} />
        ) : null}
      </WizardPanel>
      {mcpUrl !== null ? (
        <WizardFooter
          leading={step === 2 ? <ManageAccessButton environment={environment} /> : undefined}
        >
          {step === 1 ? (
            <Button variant="outline" onClick={() => setStep(0)}>
              <T>Back</T>
            </Button>
          ) : null}
          {step === 2 ? (
            <Button onClick={closeUseInAnotherApp}>
              <T>Done</T>
            </Button>
          ) : (
            <Button disabled={step === 0 ? choice === null : access === null} onClick={next}>
              <T>Next</T>
            </Button>
          )}
        </WizardFooter>
      ) : null}
    </>
  );
}

/** The level the Access step starts at: Auto, else the next one down that can be granted. */
const DEFAULT_LEVELS: readonly AuthMcpClientAccess[] = [
  "auto",
  "auto-accept-edits",
  "approval-required",
  "read-only",
];

/** Why each level cannot be granted on this environment; absent when it can. */
function useGrantableLevels(environment: EnvironmentPresentation) {
  const environmentId = environment.environmentId;
  const session = useEnvironmentSessionState(environmentId).data;
  const canMint = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const policy = useManagedPolicy(environmentId);
  const gt = useGT();
  const messages = useMessages();
  // The server refuses codes for any level when its policy keeps remote clients out.
  const remoteDenial = managedCapabilityDenial(policy, "remoteClients", messages);
  return new Map(
    AuthMcpClientAccess.literals.flatMap((level) => {
      const reason =
        remoteDenial ??
        (!canMint
          ? gt`This device needs the Manage access permission on ${{ environment: environment.label }}.`
          : session === null ||
              !mcpClientScopes(level).every((scope) => sessionGrantsScope(session, scope))
            ? gt`This device cannot grant this on ${{ environment: environment.label }}.`
            : level === "read-only"
              ? undefined
              : managedRuntimeModeDenial(policy, level, messages));
      return reason === undefined ? [] : [[level, reason] as const];
    }),
  );
}

function GateMessage({
  title,
  lines = [],
  children,
}: {
  readonly title: string;
  readonly lines?: readonly string[];
  readonly children?: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h3 className="text-base font-medium">{title}</h3>
      {lines.length > 0 ? (
        <div className="space-y-1 text-sm text-muted-foreground">
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      {children}
    </section>
  );
}

function AppStep({
  choice,
  onChoose,
}: {
  readonly choice: Choice | null;
  readonly onChoose: (choice: Choice) => void;
}) {
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">
        <T>Which app?</T>
      </h3>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {MCP_APPS.map((app) => (
          <button
            key={app.id}
            type="button"
            aria-pressed={choice === app}
            onClick={() => onChoose(app)}
            className="flex min-w-0 flex-col items-center gap-2 rounded-lg border border-transparent px-1 py-3 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary/8"
          >
            <img
              src={app.logo}
              alt=""
              className="size-10 rounded-lg ring-1 ring-black/10 dark:ring-white/12"
            />
            <span className="max-w-full truncate whitespace-nowrap text-xs font-medium">
              {app.name}
            </span>
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-pressed={choice === "other"}
        onClick={() => onChoose("other")}
        className="w-full rounded-lg border border-border px-3 py-2.5 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary/8"
      >
        <T>Something else…</T>
      </button>
    </section>
  );
}

function ConnectStep({
  environment,
  mcpUrl,
  choice,
  access,
}: {
  readonly environment: EnvironmentPresentation;
  readonly mcpUrl: string;
  readonly choice: Choice;
  readonly access: AuthMcpClientAccess;
}) {
  const [anotherWay, setAnotherWay] = useState(choice === "other");
  const gt = useGT();
  const m = useMessages();
  const app = choice === "other" ? null : choice;
  const code = (
    <ApprovalCode
      key={access}
      environmentId={environment.environmentId}
      name={environment.label}
      access={access}
    />
  );
  if (anotherWay || app === null) {
    return (
      <section className="space-y-4">
        <CopyRow label={gt`URL`} value={mcpUrl} />
        <ol className="list-decimal space-y-1 ps-5 text-sm">
          {(app?.steps ?? OTHER_MCP_APP_STEPS).map((step) => (
            <li key={step}>{m(step)}</li>
          ))}
        </ol>
        {app === null ? (
          <p className="text-xs text-muted-foreground">
            <T>Apps that require their own client ID cannot connect.</T>
          </p>
        ) : (
          <TextButton onClick={() => openLink(app.docs, m)}>
            {gt`${{ app: app.name }} help`}
          </TextButton>
        )}
        {code}
        {app === null ? null : (
          <TextButton onClick={() => setAnotherWay(false)}>
            <T>Back to commands</T>
          </TextButton>
        )}
      </section>
    );
  }
  return (
    <section className="space-y-4">
      <div className="space-y-2">
        {app.commands(mcpUrl).map((command) => (
          <CommandBlock key={command} command={command} />
        ))}
        <p className="text-xs text-muted-foreground">
          {gt`Run these where ${{ app: app.name }} runs.`}
        </p>
      </div>
      <CopyRow label={gt`URL`} value={mcpUrl} />
      {code}
      <TextButton onClick={() => setAnotherWay(true)}>
        <T>Set up another way</T>
      </TextButton>
    </section>
  );
}

function TextButton({
  onClick,
  children,
}: {
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="block text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:underline"
    >
      {children}
    </button>
  );
}

function openLink(url: string, m: M) {
  void readLocalApi()
    ?.shell.openExternal(url)
    .catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: m(msg("Could not open the link")),
        description: thrownErrorMessage(error, m) ?? url,
      }),
    );
}

/** "Get code" mints on click; the code is never copied or sent anywhere by itself. */
function ApprovalCode({
  environmentId,
  name,
  access,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly access: AuthMcpClientAccess;
}) {
  const [code, setCode] = useState<{
    readonly credential: string;
    readonly expiresAt: number;
  } | null>(null);
  const gt = useGT();
  const m = useMessages();
  const createCode = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useNowSecond();
  const live = code !== null && now < code.expiresAt;
  const mint = async () => {
    setPending(true);
    setError(null);
    const result = await createCode({
      environmentId,
      input: { label: gt`App sign-in`, access },
    });
    setPending(false);
    if (result._tag === "Success") {
      setCode({
        credential: result.value.credential,
        expiresAt: result.value.expiresAt.epochMilliseconds,
      });
    } else {
      setError(gt`Could not get a code from ${{ environment: name }}. Try again.`);
    }
  };
  const left = code === null ? 0 : Math.max(0, Math.floor((code.expiresAt - now) / 1000));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm">
          <T>
            Code to approve{" "}
            <span className="font-medium">
              <Var>{m(accessConfig[access].label)}</Var>
            </span>
          </T>
        </span>
        {live ? null : (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void mint()}>
            {pending ? gt`Getting code…` : code === null ? gt`Get code` : gt`New code`}
          </Button>
        )}
      </div>
      {code !== null ? (
        live ? (
          <>
            <CopyRow label={gt({ context: "approval code" })`Code`} value={code.credential} />
            <p className="text-xs text-muted-foreground">
              {gt`Expires ${{ time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` }} · one use`}
            </p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>The code expired.</T>
          </p>
        )
      ) : null}
      {error ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
    </div>
  );
}

function CopyRow({ label, value }: { readonly label: string; readonly value: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: namedClipboardTarget(label),
  });
  const gt = useGT();
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-sm">{value}</span>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Copy ${{ label }}`}
        onClick={() => copyToClipboard(value, undefined)}
      >
        {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </Button>
    </div>
  );
}

/** Opens this environment's settings, where its authorized clients live. */
function ManageAccessButton({ environment }: { readonly environment: EnvironmentPresentation }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="ghost"
      onClick={() => {
        closeUseInAnotherApp();
        void navigate({ to: "/settings/access", search: { machine: environment.environmentId } });
      }}
    >
      <T>Manage access</T>
    </Button>
  );
}
