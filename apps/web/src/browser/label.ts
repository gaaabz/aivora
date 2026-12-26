/**
 * The browser control's accessible name, by the action it will take.
 *
 * It lives here, beside `./control.ts` and `./BrowserToggle.tsx`, because it was the last thing the
 * adapted rail (`apps/web/src/chat/sidebar/footer.ts`) still gave the copied window, and that shell
 * is deleted (`odd/tasks/t3-ui-copy.md`, S4). The browser is not UI the copy replaces: it is a
 * window-wide surface, `~/browser/` is its home, and the label belongs with the control that wears
 * it instead of with a rail that is going away.
 *
 * The control is a toggle whose pressed state already says whether the view is on screen; naming
 * the action instead of the surface keeps an icon-only button operable from the keyboard and from a
 * screen reader without guessing. It is the button's `aria-label` and its tooltip, so the words are
 * the whole name the control has.
 */
export function browserLabel(open: boolean): string {
  return open ? "Cerrar el navegador" : "Abrir el navegador"
}
