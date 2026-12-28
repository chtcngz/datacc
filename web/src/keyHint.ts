export const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** These are Ctrl on a Mac too: macOS keeps ⌘Q and ⌘Space for itself. */
const KEPT = /^Ctrl\+(Q\b|Space\b|\.)/;

/** A text that names shortcuts, as this computer's keyboard has them: "Save (Ctrl+S)" is "Save (⌘S)" on a Mac. */
export function keyHint(text: string, mac = MAC): string {
  if (!mac) return text;
  return text.replace(/\bCtrl\+(?:(?:Alt|Shift)\+)*(?:\w+|\S)/g, (keys) =>
    (KEPT.test(keys) ? keys.replace('Ctrl+', '⌃') : keys.replace('Ctrl+', '⌘')).replace('Alt+', '⌥').replace('Shift+', '⇧'),
  );
}
