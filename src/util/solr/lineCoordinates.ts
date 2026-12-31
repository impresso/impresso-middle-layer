type XYWH = [number, number, number, number] // x, y, width, height

export interface TokenCoordinates {
  c: XYWH
  s: number // start character offset
  l: number // length of the token in characters
  hy1?: boolean // first part of a word that is hyphenated at the end of a line
}

export interface PageTokens {
  id: string // page ID
  t?: TokenCoordinates[]
}

const getBoundingBox = (boxes: XYWH[]): XYWH => {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y, w, h] of boxes) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + w)
    bottom = Math.max(bottom, y + h)
  }
  return [left, top, right - left, bottom - top]
}

/**
 * A line break is the end offset of the last token of the line. The first part of a
 * hyphenated word is not in the text, so there the line break is the token's start offset.
 */
const isLastTokenOfLine = (token: TokenCoordinates, lineBreak: number): boolean =>
  token.hy1 ? token.s === lineBreak : token.s + token.l >= lineBreak

/**
 * Compute the box of every line from the boxes of its tokens.
 *
 * The lines of all pages together have the same order and number as `lineBreaks`.
 * If they do not match, no line can be trusted and the result is empty.
 *
 * @param pages pages with their tokens, in reading order.
 * @param lineBreaks offsets of the line breaks in the text of the content item.
 * @returns the line boxes by page ID.
 */
export const getLineCoordinatesByPage = (pages: PageTokens[], lineBreaks: number[]): Map<string, XYWH[]> => {
  const linesByPage = new Map<string, XYWH[]>()
  let lineIndex = 0

  for (const page of pages) {
    const lines: XYWH[] = []
    let boxes: XYWH[] = []
    for (const token of page.t ?? []) {
      boxes.push(token.c)
      if (lineIndex < lineBreaks.length && isLastTokenOfLine(token, lineBreaks[lineIndex])) {
        lines.push(getBoundingBox(boxes))
        boxes = []
        lineIndex += 1
      }
    }
    linesByPage.set(page.id, lines)
  }

  return lineIndex === lineBreaks.length ? linesByPage : new Map()
}
