/** Small line-drawing Chestnut logo used by the welcome notes. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 64 64" fill="none" stroke="#8a5a32" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
<path d="M32 9c-3 5-9 9-15 15-6 6-8 13-6 20 2 7 10 12 21 12s19-5 21-12c2-7 0-14-6-20-6-6-12-10-15-15z"/>
<path d="M32 9l1.5-4"/>
<path d="M12.5 42c6 3.5 12.5 5 19.5 5s13.5-1.5 19.5-5"/>
<path d="M22 24c-3 3-4.5 6.5-5 10"/>
<path d="M24 51.5h.01M32 52.5h.01M40 51.5h.01"/>
</svg>
`;

export const DEFAULT_README_LOGO_FILE = "chestnut-logo.svg";

export function defaultReadmeLogoBytes(): Uint8Array {
  return new TextEncoder().encode(LOGO_SVG);
}
