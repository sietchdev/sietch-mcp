/**
 * The Sietch mark: a sunset circle split by a forked path, the lower piece set apart.
 * Gradients and the mask need ids that are unique per copy on a page: a copy inside a hidden
 * element would otherwise break the others that point at its gradients.
 */
export function markInner(id: string): string {
  return `<defs>
<linearGradient id="${id}-a" gradientUnits="userSpaceOnUse" x1="8" y1="6" x2="24" y2="37"><stop offset="0" stop-color="#c4cad4"/><stop offset="0.4" stop-color="#d8c8cc"/><stop offset="0.7" stop-color="#f05a40"/><stop offset="1" stop-color="#ec3127"/></linearGradient>
<radialGradient id="${id}-b" gradientUnits="userSpaceOnUse" cx="37" cy="17" r="15"><stop offset="0" stop-color="#ffb81f"/><stop offset="0.5" stop-color="#fa8d22" stop-opacity="0.8"/><stop offset="1" stop-color="#f46a2c" stop-opacity="0"/></radialGradient>
<mask id="${id}-m" maskUnits="userSpaceOnUse" x="0" y="0" width="40" height="40"><rect width="40" height="40" fill="#fff"/><path d="M18.7 8.4 H21.3 V15.4 C21.3 20.6 26.6 24.4 35.4 27.6 L40 29 V40 H0 V29 L4.6 27.6 C13.4 24.4 18.7 20.6 18.7 15.4 Z" fill="#000"/></mask>
</defs>
<g mask="url(#${id}-m)"><circle cx="20" cy="20" r="17" fill="url(#${id}-a)"/><circle cx="20" cy="20" r="17" fill="url(#${id}-b)"/></g>
<path d="M20 19.4 C20.6 25.2 25.6 30.6 29.6 34.1 A17 17 0 0 1 10.4 34.1 C14.4 30.6 19.4 25.2 20 19.4 Z" fill="url(#${id}-a)"/>`.replace(/\n/g, "");
}

export function markSvg(id: string): string {
  return `<svg viewBox="0 0 40 40" aria-hidden="true">${markInner(id)}</svg>`;
}
