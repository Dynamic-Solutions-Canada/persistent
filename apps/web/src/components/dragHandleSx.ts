/**
 * Colour of a list row's drag handle. Deliberately faint: the handle is always
 * shown on touch screens, and at full icon strength a column of them read as
 * part of the content. A partly transparent tertiary keeps it that faint in
 * both light and dark themes; it firms up under the pointer, so it is still
 * findable on desktop.
 *
 * Set through `--Icon-color`, not `color`: Joy colours Material icons from that
 * variable (falling back to `text.icon`) and ignores the surrounding text
 * colour, so a plain `color` here changes nothing on screen.
 */
export const dragHandleColorSx = {
  '--Icon-color':
    'color-mix(in srgb, var(--joy-palette-text-tertiary) 55%, transparent)',
  '&:hover': { '--Icon-color': 'var(--joy-palette-text-secondary)' },
} as const
