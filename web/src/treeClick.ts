/**
 * Whether a click on a tree row opens or closes it. The browser sends a double click as two clicks
 * (`detail` 1, then 2) before `dblclick`: only the first one counts, so that a double click does not
 * open the row and close it again.
 */
export function isToggleClick(e: { detail: number }): boolean {
  return e.detail <= 1;
}
