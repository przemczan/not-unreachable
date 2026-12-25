import { cn, toCssLength } from "../lib/index.ts";
import { LOCKUP_HEIGHT, LOCKUP_WIDTH, NAME_LEFT, nameOutline } from "./name-outline.ts";
import { PRODUCT_NAME } from "./product-name.ts";
import { toneClasses, type BrandTone } from "./tone.ts";

const NAME_VIEW_BOX = `${NAME_LEFT} 0 ${LOCKUP_WIDTH - NAME_LEFT} ${LOCKUP_HEIGHT}`;

export interface WordmarkProps {
  /**
   * `auto` follows the theme; `light` / `dark` keep that theme's colours; `mono-ink` / `mono-white`
   * are one colour.
   * @defaultValue "auto"
   */
  tone?: BrandTone;
  /**
   * The height of the lockup the name belongs to (the mark's side), in px, as in `<Logo />`.
   * @defaultValue 24
   */
  size?: number;
  className?: string;
}

/**
 * The name as the logo draws it: a lowercase "notunreachable", "not" in the accent colour and the
 * rest in `fg-1` (see name-outline.ts). An image named "NotUnreachable". Screens show it through
 * `<Logo />`; use the Wordmark alone only where the mark would repeat a nearby one.
 *
 * @example <Wordmark size={28} />
 */
export function Wordmark({ tone = "auto", size = 24, className }: WordmarkProps) {
  const { theme, text, not } = toneClasses(tone);
  return (
    <svg
      viewBox={NAME_VIEW_BOX}
      role="img"
      aria-label={PRODUCT_NAME}
      focusable="false"
      data-theme={theme}
      style={{ "--nu-wordmark-size": toCssLength(size) }}
      className={cn("block h-(--nu-wordmark-size) w-auto flex-none", className)}
    >
      <path d={nameOutline.not} fill="currentColor" className={not} />
      <path d={nameOutline.unreachable} fill="currentColor" className={text} />
    </svg>
  );
}
