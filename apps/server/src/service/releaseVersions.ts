import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  cliReleaseChannelOf,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  releaseAssetUrl,
  updateFeedFileName,
  type CliReleaseChannel,
} from "@t3tools/shared/cliRelease";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import { isExactServiceVersion } from "./serviceProtocol.ts";

/** Preview builds are never offered as updates. */
type UpdateChannel = Exclude<CliReleaseChannel, "preview">;

export class ReleaseLookupError extends Schema.TaggedError<ReleaseLookupError>()(
  "ReleaseLookupError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}

const ReleaseIndex = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.optional(Schema.Boolean),
  }),
);
const decodeReleaseIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseIndex));

const RELEASE_INDEX_TIMEOUT = Duration.seconds(30);
const RELEASE_INDEX_MAX_PAGES = 10;

export const resolveNewestVersion = Effect.fn("service.release_versions.resolve_newest")(function* (
  channel: UpdateChannel,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* HostProcess.Environment;
  const githubToken = environment.GH_TOKEN?.trim() || environment.GITHUB_TOKEN?.trim() || undefined;
  // GitHub includes every asset and release note. Try a short first page for frequent
  // background checks, then restart at page one at full size to avoid skipping releases.
  const recentCount = channel === "nightly" ? 5 : 20;
  for (let page = 0; page <= RELEASE_INDEX_MAX_PAGES; page += 1) {
    const url = page === 0 ? cliReleaseIndexPageUrl(1, recentCount) : cliReleaseIndexPageUrl(page);
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
    );
    const authenticatedRequest =
      githubToken === undefined
        ? request
        : HttpClientRequest.setHeader(request, "Authorization", `Bearer ${githubToken}`);
    const body = yield* httpClient.execute(authenticatedRequest).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.mapError((error) => {
        const status =
          HttpClientError.isHttpClientError(error) && error.reason._tag === "StatusCodeError"
            ? error.reason.response.status
            : undefined;
        if (githubToken !== undefined && (status === 401 || status === 403)) {
          return new ReleaseLookupError({
            reason:
              "GitHub rejected the token in GH_TOKEN or GITHUB_TOKEN while listing t3 releases.",
            cause: error,
          });
        }
        return new ReleaseLookupError({ reason: "Could not list t3 releases.", cause: error });
      }),
      Effect.timeoutOrElse({
        duration: RELEASE_INDEX_TIMEOUT,
        orElse: () =>
          Effect.fail(new ReleaseLookupError({ reason: "Timed out listing t3 releases." })),
      }),
    );
    const releases = yield* decodeReleaseIndex(body).pipe(
      Effect.mapError(
        (cause) =>
          new ReleaseLookupError({
            reason: "The t3 release index had an unexpected shape.",
            cause,
          }),
      ),
    );
    const version = newestCliReleaseVersion(releases, channel);
    if (version !== undefined) return version;
    if (releases.length === 0) break;
  }
  return yield* new ReleaseLookupError({ reason: `No published ${channel} release was found.` });
});

/** The version an update mirror's feed file for this platform offers on `channel`. */
export const resolveMirrorVersion = Effect.fn("service.release_versions.resolve_mirror")(function* (
  mirror: { readonly organization: string; readonly feedUrl: string },
  channel: UpdateChannel,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const fileName = updateFeedFileName(
    channel === "nightly" ? "nightly" : "latest",
    yield* HostProcess.Platform,
    yield* HostProcess.Architecture,
  );
  const url = releaseAssetUrl(mirror.feedUrl, fileName);
  // Not the URL, whose query can hold the mirror's access token.
  const unreadable = new ReleaseLookupError({
    reason: `Could not read ${fileName} from ${mirror.organization}'s update mirror.`,
  });
  const body = yield* httpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.mapError(() => unreadable),
    Effect.timeoutOrElse({
      duration: RELEASE_INDEX_TIMEOUT,
      orElse: () => Effect.fail(unreadable),
    }),
  );
  const { fromYaml } = yield* Effect.promise(() => import("@t3tools/shared/schemaYaml"));
  const { version } = yield* Schema.decodeEffect(
    fromYaml(Schema.Struct({ version: Schema.String })),
  )(body).pipe(Effect.mapError(() => unreadable));
  if (!isExactServiceVersion(version) || cliReleaseChannelOf(version) !== channel) {
    return yield* unreadable;
  }
  return version;
});
