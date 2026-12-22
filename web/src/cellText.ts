const DATE_TIME = /^(\d{4,}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?(?:([+-]\d\d(?::\d\d)*)|Z)?$/;

/**
 * A timestamp as the grid shows it: "2026-12-22 08:08:51.43 +00:00". Nothing is rounded or moved to
 * another time zone. Other text comes back as it is.
 */
export function readableDate(value: string): string {
  const m = DATE_TIME.exec(value);
  if (!m) return value;
  const [, date, time, fraction = '', offset] = m;
  const zone = offset ?? (value.endsWith('Z') ? '+00:00' : '');
  return `${date} ${time}${fraction.replace(/\.?0+$/, '')}${zone && ` ${zone}`}`;
}

export function isDateTimeType(dataType: string): boolean {
  return dataType.toLowerCase().startsWith('timestamp');
}

/** The character a key press types, or null if it is a shortcut or a named key. */
export function typedCharacter(e: {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  getModifierState: (key: string) => boolean;
}): string | null {
  if ([...e.key].length !== 1) return null;
  // AltGr, which types @, # and the like on a Turkish keyboard, comes as Ctrl+Alt on Windows.
  if ((e.ctrlKey || e.altKey || e.metaKey) && !e.getModifierState('AltGraph')) return null;
  return e.key;
}
