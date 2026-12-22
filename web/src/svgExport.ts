import { triggerBlobDownload } from './sqlPreview';

/** The styles a saved file needs, since it has no stylesheet. */
const EXPORTED = [
  'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'font-family', 'font-size',
  'font-weight', 'text-anchor',
];

/** Saves a drawn part of the page as an SVG file that looks the same on its own. */
export function saveSvg(
  drawn: SVGElement,
  view: { x: number; y: number; width: number; height: number },
  background: string,
  filename: string,
): void {
  const copy = drawn.cloneNode(true) as SVGElement;
  copy.removeAttribute('transform');
  const originals = drawn.querySelectorAll('*');
  copy.querySelectorAll('*').forEach((el, i) => {
    const style = getComputedStyle(originals[i]);
    for (const name of EXPORTED) el.setAttribute(name, style.getPropertyValue(name));
    el.removeAttribute('class');
  });
  const { x, y, width, height } = view;
  const text =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" width="${width}" height="${height}">` +
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="${background}"/>` +
    `${new XMLSerializer().serializeToString(copy)}</svg>`;
  triggerBlobDownload(new Blob([text], { type: 'image/svg+xml' }), filename);
}
