// Pure catalogue geometry and scrollbar mapping. DOM reads/writes stay in ui.js.
export function cardGeometry({width, gap, list, cardWidth, windowHeight, windowWidth}) {
  const columns = list ? 1 : Math.max(1, Math.floor((width + gap) / (cardWidth + gap)))
  const w = (width - gap * (columns - 1)) / columns
  const h = list ? 65 : Math.round(Math.min(w * (windowHeight <= 795 ? .88 : .94), 285)) + (windowWidth >= 1550 ? 59 : 52)
  return {gap, w, h, columns, stride: h + gap}
}

// Chromium has a maximum useful element height. Project logical rows into a
// bounded physical scroll range so the last row remains reachable.
export function scrollProjection({total, columns, stride, gap, pad, visible}) {
  const height = Math.max(0, Math.ceil(total / columns) * stride - gap)
  const track = Math.min(height, 8000000)
  const range = Math.max(0, track + pad - visible)
  const extent = Math.max(0, height + pad - visible)
  const scale = range && height > track ? extent / range : 1
  return {
    track, extent, scale,
    logicalTop(y) {
      return scale === 1 ? y : y >= range - 1 ? extent : Math.max(0, Math.round(y * scale))
    },
    physicalTop(y) {
      return Math.min(extent, Math.max(0, y)) / scale
    }
  }
}

export function visibleRows({top, visible, stride, columns, total}) {
  return {
    first: Math.max(0, Math.floor(top / stride) - 1) * columns,
    last: Math.min(total, (Math.ceil((top + visible) / stride) + 2) * columns)
  }
}
