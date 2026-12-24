import type { SVGProps } from "react";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="16 14 96 96" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M40 37L55 46V67L40 76L25 67V46L40 37Z"
        stroke="currentColor"
        strokeWidth="6.5"
        strokeLinejoin="round"
        opacity="0.7"
      />
      <path
        d="M88 37L103 46V67L88 76L73 67V46L88 37Z"
        stroke="currentColor"
        strokeWidth="6.5"
        strokeLinejoin="round"
        opacity="0.7"
      />
      <path
        d="M57 90V75C57 70 53 67 48 63L45 60V31L64 20L83 31V60L80 63C75 67 71 70 71 75V90"
        stroke="currentColor"
        strokeWidth="7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M64 34V104M64 47L54 38M64 47L74 38M40 53V92M88 53V92"
        stroke="currentColor"
        strokeWidth="6.5"
        strokeLinecap="round"
      />
      <path
        d="M27 94H46C51 94 56 91 57 86M101 94H82C77 94 72 91 71 86M64 93L52 104M64 93L76 104"
        stroke="currentColor"
        strokeWidth="6"
        strokeLinecap="round"
      />
    </svg>
  );
}
