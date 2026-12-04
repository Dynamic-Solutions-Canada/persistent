/**
 * A list arranged into groups by `lib/listArrange.ts`: each group's heading (none
 * for the single ungrouped list) above its items, at the lists' usual rhythm.
 */
import type { ReactNode } from 'react'
import Stack from '@mui/joy/Stack'
import Typography from '@mui/joy/Typography'
import type { ItemGroup } from '../lib/listArrange.js'

export function GroupedList<T>({
  groups,
  renderItem,
}: {
  groups: readonly ItemGroup<T>[]
  renderItem: (item: T) => ReactNode
}) {
  return (
    <Stack spacing={2}>
      {groups.map((group) => (
        <Stack key={group.key} spacing={1.5}>
          {group.label && (
            <Typography
              level="body-sm"
              sx={{ color: 'text.secondary', fontWeight: 'lg' }}
            >
              {group.label}
            </Typography>
          )}
          {group.items.map(renderItem)}
        </Stack>
      ))}
    </Stack>
  )
}
