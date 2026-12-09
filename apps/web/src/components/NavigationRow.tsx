/**
 * A row that opens another page: an optional icon, a title, an optional line of
 * description and a trailing chevron, the whole row one tap target. Put rows in a
 * Joy `List` inside a `Card` (`NavigationRowList`), the way the Settings index
 * lists its pages.
 */
import type { ReactNode } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import Card from '@mui/joy/Card'
import List from '@mui/joy/List'
import ListDivider from '@mui/joy/ListDivider'
import ListItem from '@mui/joy/ListItem'
import ListItemButton from '@mui/joy/ListItemButton'
import ListItemContent from '@mui/joy/ListItemContent'
import ListItemDecorator from '@mui/joy/ListItemDecorator'
import Typography from '@mui/joy/Typography'
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded'
import { Children, Fragment } from 'react'

export function NavigationRow({
  to,
  icon,
  title,
  description,
}: {
  /** The route the row opens. */
  to: string
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
}) {
  return (
    <ListItem>
      <ListItemButton component={RouterLink} to={to} sx={{ py: 1.25 }}>
        {icon && <ListItemDecorator>{icon}</ListItemDecorator>}
        <ListItemContent>
          <Typography level="title-sm">{title}</Typography>
          {description && (
            <Typography level="body-sm" textColor="text.tertiary">
              {description}
            </Typography>
          )}
        </ListItemContent>
        <ChevronRightRoundedIcon aria-hidden="true" />
      </ListItemButton>
    </ListItem>
  )
}

/** One outlined card of `NavigationRow`s, divided by hairlines. */
export function NavigationRowList({ children }: { children: ReactNode }) {
  // Falsy children (a row a host does not offer) are dropped before dividing,
  // so no divider is left dangling at either end.
  const rows = Children.toArray(children)

  return (
    <Card variant="outlined" sx={{ p: 0, overflow: 'hidden' }}>
      <List sx={{ '--ListItem-paddingX': '16px' }}>
        {rows.map((row, index) => (
          <Fragment key={index}>
            {index > 0 && <ListDivider />}
            {row}
          </Fragment>
        ))}
      </List>
    </Card>
  )
}
