/**
 * Colour of a list row's drag handle. Deliberately faint: the handle is always
 * shown on touch screens, and at full tertiary strength a column of them read
 * as part of the content. A partly transparent tertiary keeps it that faint in
 * both light and dark themes; it firms up under the pointer, so it is still
 * findable on desktop.
 */
export const dragHandleColorSx = {
  color:
    'color-mix(in srgb, var(--joy-palette-text-tertiary) 55%, transparent)',
  '&:hover': { color: 'text.secondary' },
} as const
