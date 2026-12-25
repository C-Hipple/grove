import { useGT } from "gt-react";
import { AudioLinesIcon, FilmIcon, ImageIcon } from "lucide-react";
import { use, type ReactNode } from "react";
import { create } from "zustand";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { MarkdownLinkContext } from "./ChatMarkdownMedia";
import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";

// Kept in memory only, so a reload asks again.
const useAllowedRemoteMedia = create<{
  readonly urls: ReadonlySet<string>;
  readonly allow: (url: string) => void;
}>((set) => ({
  urls: new Set(),
  allow: (url) => set(({ urls }) => ({ urls: new Set(urls).add(url) })),
}));

/**
 * Agent text can put private data in a media URL, and loading the URL sends it. Rendering is not a
 * click, so remote media waits for one.
 */
export function RemoteMediaGate(props: {
  readonly src: string;
  readonly kind: "image" | "video" | "audio";
  readonly alt: string;
  readonly copyMarkdown?: string | undefined;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { src, kind, alt, copyMarkdown } = props;
  const insideLink = use(MarkdownLinkContext);
  const allowed = useAllowedRemoteMedia((state) => state.urls.has(src));
  const allow = useAllowedRemoteMedia((state) => state.allow);
  if (allowed) return props.children;

  const host = resolveExternalWebLinkHost(src) ?? src;
  const icon =
    kind === "audio" ? (
      <AudioLinesIcon aria-hidden />
    ) : kind === "video" ? (
      <FilmIcon aria-hidden />
    ) : (
      <ImageIcon aria-hidden />
    );
  // A button inside a link is invalid HTML, so linked media stays the link's label.
  if (insideLink) {
    return (
      <span
        data-markdown-copy={copyMarkdown}
        className="inline-flex max-w-full items-center gap-1 align-middle [&_svg]:size-3.5 [&_svg]:shrink-0"
      >
        {icon}
        <span className="truncate">{alt || host}</span>
      </span>
    );
  }
  const label =
    kind === "audio"
      ? gt`Load audio from ${{ host }}`
      : kind === "video"
        ? gt`Load video from ${{ host }}`
        : gt`Load image from ${{ host }}`;
  return (
    <span data-markdown-copy={copyMarkdown} className="inline-flex max-w-full align-middle">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button size="xs" variant="outline" className="max-w-full" onClick={() => allow(src)} />
          }
        >
          {icon}
          <span data-thread-find-ignore className="truncate">
            {[label, alt].filter(Boolean).join(" · ")}
          </span>
        </TooltipTrigger>
        <TooltipPopup variant="code">{src}</TooltipPopup>
      </Tooltip>
    </span>
  );
}
