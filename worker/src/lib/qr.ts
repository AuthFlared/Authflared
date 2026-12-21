// A QR code as inline SVG, made on the server. The text being encoded is the authenticator enrollment link, which contains the
// secret, so it must never go to a QR image service or to any other host: this runs here, and the page carries only the result.
// The code itself comes from the `uqr` package (MIT, no dependencies); this file only turns its matrix into markup.
import { encode } from "uqr";
import { escapeHtml } from "../views/html";

const QUIET_ZONE = 4; // modules of white around the code, as the QR standard requires for reliable scanning

/**
 * `<svg>` markup for `text`, or null when it cannot be encoded (too long). Always black on white, whatever the page theme, because
 * scanners need that contrast. Error correction level M. `label` is the accessible name.
 */
export function qrSvg(text: string, label: string): string | null {
  let matrix: boolean[][];
  try {
    matrix = encode(text, { ecc: "M", border: 0 }).data;
  } catch {
    return null;
  }
  const size = matrix.length;
  const total = size + 2 * QUIET_ZONE;
  // One path: a horizontal bar for every run of dark modules in a row. Only digits and a few letters, no user text.
  let path = "";
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!matrix[y][x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && matrix[y][x]) x++;
      path += `M${start + QUIET_ZONE} ${y + QUIET_ZONE}h${x - start}v1h-${x - start}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${escapeHtml(label)}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path fill="#000000" d="${path}"/></svg>`;
}
