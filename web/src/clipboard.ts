/**
 * Puts text on the clipboard. In a frame of another site (datacc inside Rıhtım) and on a plain http
 * address the browser refuses navigator.clipboard, but still allows the copy command of a key press.
 */
export async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Not allowed here.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.cssText = 'position:fixed;top:0;opacity:0';
  const had = document.activeElement;
  document.body.append(area);
  area.select();
  const done = document.execCommand('copy');
  area.remove();
  if (had instanceof HTMLElement) had.focus({ preventScroll: true });
  if (!done) throw new Error('The browser does not allow copying here.');
}
