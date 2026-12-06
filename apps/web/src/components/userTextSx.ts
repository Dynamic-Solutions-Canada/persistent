/**
 * How text the user typed is laid out wherever it is shown: their own line breaks
 * kept (details are written in a multi-line field), and a long unbroken run such as
 * a URL broken wherever it must, so it wraps inside its card instead of running past
 * the edge (GitHub issue #37). `anywhere` rather than `break-word` because only it
 * also shrinks the text's minimum width, which a flex row needs to wrap it at all.
 */
export const userTextSx = {
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
} as const
