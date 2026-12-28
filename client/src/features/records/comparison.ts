export function compareNoteText(before: string, after: string) {
  const left = before === '' ? [] : before.split('\n')
  const right = after === '' ? [] : after.split('\n')
  const removed = left.map((line) => ({ line, changed: true }))
  const added = right.map((line) => ({ line, changed: true }))
  let start = 0
  let leftEnd = left.length
  let rightEnd = right.length
  while (start < leftEnd && start < rightEnd && left[start] === right[start]) {
    removed[start].changed = added[start].changed = false
    start += 1
  }
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    removed[--leftEnd].changed = added[--rightEnd].changed = false
  }
  const rows = leftEnd - start
  const columns = rightEnd - start
  // Keep comparison bounded for very large notes. Shared edges are always retained.
  if (rows && columns && rows * columns <= 250_000) {
    const width = columns + 1
    const lengths = new Uint32Array((rows + 1) * width)
    for (let row = rows - 1; row >= 0; row -= 1) {
      for (let column = columns - 1; column >= 0; column -= 1) {
        const cell = row * width + column
        lengths[cell] = left[start + row] === right[start + column]
          ? 1 + lengths[cell + width + 1]
          : Math.max(lengths[cell + width], lengths[cell + 1])
      }
    }
    let row = 0
    let column = 0
    while (row < rows && column < columns) {
      const cell = row * width + column
      if (left[start + row] === right[start + column]) {
        removed[start + row].changed = added[start + column].changed = false
        row += 1
        column += 1
      } else if (lengths[cell + width] >= lengths[cell + 1]) row += 1
      else column += 1
    }
  }
  return {
    removed, added,
    removedCount: removed.filter(({ changed }) => changed).length,
    addedCount: added.filter(({ changed }) => changed).length,
  }
}
