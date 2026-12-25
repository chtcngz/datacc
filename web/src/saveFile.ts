declare global {
  interface Window {
    /** Asked by the pages in a frame (public/panels). */
    dataccSave?: (blob: Blob, name: string) => Promise<boolean>;
  }
}

/**
 * Where the program around datacc takes files to save: given after "#" (save=./…), under datacc's own
 * address only. A window that is no browser may drop a download without a word.
 */
export function savePlace(hash: string): string {
  const at = new URLSearchParams(hash.replace(/^#/, '')).get('save') ?? '';
  return /^\.\/[\w-][\w./-]*$/.test(at) && !at.includes('..') ? at : '';
}

const place = typeof window === 'undefined' ? '' : savePlace(window.location.hash);

/** Gives a file to the user. false: it is known not to have been saved. */
export async function saveFile(blob: Blob, name: string, to = place): Promise<boolean> {
  if (to) {
    try {
      const answer = await fetch(`${to}?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        credentials: 'omit',
        body: blob,
      });
      return answer.ok; // what went wrong is told by the program that saves
    } catch {
      return false;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

if (typeof window !== 'undefined') window.dataccSave = saveFile;
