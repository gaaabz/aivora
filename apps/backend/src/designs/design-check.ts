export const MIN_TEXT_PX = 28
export const MAX_FINDINGS = 8

const MIN_FAITHFUL_TEXT_PX = 10
const MIN_FAITHFUL_CONTRAST = 1.05
const LARGE_TEXT_PX = 64
const LARGE_BOLD_TEXT_PX = 52
const MIN_CONTRAST = 4.5
const MIN_LARGE_CONTRAST = 3
const PALETTE_REACH = 6

export function measureScript(families: readonly string[], faithful = false): string {
  const minText = faithful ? MIN_FAITHFUL_TEXT_PX : MIN_TEXT_PX
  return `(async () => {
  const families = new Set(${JSON.stringify(families.map((name) => name.toLowerCase()))})
  const width = innerWidth
  const height = innerHeight
  const root = document.getElementById("aivora-root")
  const elements = [...root.querySelectorAll("*")]
  const findings = []
  const seen = new Set()
  const quote = (text) => {
    const clean = text.replace(/\\s+/g, " ").trim()
    return "«" + (clean.length > 40 ? clean.slice(0, 39) + "…" : clean) + "»"
  }
  const lost = new Set()
  const report = (key, message) => {
    if (seen.has(key)) return
    seen.add(key)
    findings.push(message)
  }
  root.getBoundingClientRect()
  await document.fonts.ready
  const pictures = elements.filter((element) => element.tagName === "IMG")
  await Promise.all(pictures.map((picture) => picture.decode().catch(() => undefined)))

  for (const { family, status } of document.fonts) {
    if (status === "error") {
      report("broken " + family, "El archivo de la letra " + family + " no se pudo abrir. Usa otra y dilo.")
    }
  }

  for (const [index, picture] of pictures.entries()) {
    const box = picture.getBoundingClientRect()
    const shownWidth = Math.min(box.right, width) - Math.max(box.left, 0)
    const shownHeight = Math.min(box.bottom, height) - Math.max(box.top, 0)
    const name = "La imagen " + (index + 1)
    if (picture.naturalWidth === 0) {
      report(picture, name + " no se pudo cargar.")
    } else if (shownWidth < 4 || shownHeight < 4 || !picture.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
      report(picture, name + " no se ve en el lienzo.")
    } else if (getComputedStyle(picture).objectFit === "fill") {
      const drift = (picture.offsetWidth / picture.offsetHeight) * (picture.naturalHeight / picture.naturalWidth)
      if (Math.abs(drift - 1) > 0.03) report(picture, name + " sale deformada. Usa object-fit: cover o contain.")
    }
  }

  for (const element of [root, ...elements]) {
    for (const pseudo of ["::before", "::after"]) {
      const content = getComputedStyle(element, pseudo).content
      if (content !== "none" && content !== "normal" && /[\\p{L}\\p{N}]/u.test(content)) {
        report(pseudo, "Hay texto en " + pseudo + " (content). Escríbelo en el html para poder comprobarlo.")
      }
    }
  }

  const scaleOf = (element) => {
    let scale = 1
    for (let at = element; at !== null && at !== document.body; at = at.parentElement) {
      const style = getComputedStyle(at)
      if (style.transform !== "none") {
        const { a, b, c, d } = new DOMMatrix(style.transform)
        scale *= Math.sqrt(Math.abs(a * d - b * c))
      }
      if (style.scale !== "none") scale *= Number.parseFloat(style.scale)
    }
    return scale * (element.currentCSSZoom ?? 1)
  }
  const clipsOf = (element) => {
    const clips = []
    for (let at = element; at !== root && at !== null; at = at.parentElement) {
      const style = getComputedStyle(at)
      if (style.overflowX !== "visible" || style.overflowY !== "visible") clips.push(at.getBoundingClientRect())
    }
    return clips
  }
  const transformed = (text, style) =>
    style.textTransform === "uppercase" ? text.toUpperCase()
      : style.textTransform === "lowercase" ? text.toLowerCase() : text

  const pen = new OffscreenCanvas(1, 1).getContext("2d")
  const words = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.data.trim() === "") continue
    const element = node.parentElement
    const style = getComputedStyle(element)
    const label = quote(node.data)
    const family = style.fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "")
    if (!families.has(family.toLowerCase())) {
      report("font " + family, "El tipo de letra «" + family + "» no está disponible (" + label + ").")
    }
    const scale = scaleOf(element)
    const size = Number.parseFloat(style.fontSize) * scale
    if (size < ${minText} - 0.5) {
      report("small" + label, "El texto " + label + " mide " + Math.round(size) + "px y el mínimo es ${minText}px.")
    }
    const large = size >= ${LARGE_TEXT_PX} || (size >= ${LARGE_BOLD_TEXT_PX} && Number(style.fontWeight) >= 700)
    const clips = clipsOf(element)
    pen.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ")
    for (const match of node.data.matchAll(/\\S+/g)) {
      const range = document.createRange()
      range.setStart(node, match.index)
      range.setEnd(node, match.index + match[0].length)
      const boxes = [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0)
      if (boxes.length === 0) {
        lost.add(label)
        report("hidden" + label, "El texto " + label + " no se ve.")
        continue
      }
      const metrics = pen.measureText(transformed(match[0], style))
      const natural = (metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * scale
      const inks = boxes.map((box) => {
        const upright = Math.abs(box.height - natural) < natural * 0.1
        return {
          left: box.left,
          right: box.right - (upright ? Math.max(0, Number.parseFloat(style.letterSpacing) || 0) * scale : 0),
          top: box.top + (upright ? (metrics.fontBoundingBoxAscent - metrics.actualBoundingBoxAscent) * scale : 0),
          bottom: box.bottom - (upright ? (metrics.fontBoundingBoxDescent - metrics.actualBoundingBoxDescent) * scale : 0),
        }
      })
      for (const ink of inks) {
        if (ink.left < -1 || ink.top < -1 || ink.right > width + 1 || ink.bottom > height + 1) {
          lost.add(label)
          report("out" + label, "El texto " + label + " se sale del lienzo.")
        } else if (clips.some((box) => ink.left < box.left - 2 || ink.right > box.right + 2 || ink.top < box.top - 2 || ink.bottom > box.bottom + 2)) {
          lost.add(label)
          report("cut" + label, "El texto " + label + " queda cortado por su caja.")
        }
      }
      const letters = []
      let at = match.index
      for (const letter of match[0]) {
        if (/[\\p{L}\\p{N}]/u.test(letter)) {
          range.setStart(node, at)
          range.setEnd(node, at + letter.length)
          const box = range.getBoundingClientRect()
          if (box.width > 0) {
            const own = pen.measureText(transformed(letter, style))
            const upright = Math.abs(box.height - natural) < natural * 0.1
            letters.push({
              area: [box.left, box.top, box.right, box.bottom],
              left: box.left,
              right: box.right,
              top: box.top + (upright ? (own.fontBoundingBoxAscent - own.actualBoundingBoxAscent) * scale : 0),
              bottom: box.bottom - (upright ? (own.fontBoundingBoxDescent - own.actualBoundingBoxDescent) * scale : 0),
              base: box.bottom,
            })
          }
        }
        at += letter.length
      }
      words.push({ label, letters, large, size })
    }
  }

  for (const [index, one] of words.entries()) {
    for (const other of words.slice(index + 1)) {
      const deep = Math.max(3, Math.min(one.size, other.size) * 0.03)
      const crossed = one.letters.some((a) => other.letters.some((b) =>
        Math.abs(a.base - b.base) > 1 &&
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > deep &&
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > deep))
      if (!crossed) continue
      report("over" + one.label + other.label, one.label === other.label
        ? "Dos líneas del texto " + one.label + " se pisan. Aumenta line-height."
        : "Los textos " + one.label + " y " + other.label + " se pisan.")
    }
  }

  globalThis.aivoraWords = words.filter(({ label }) => !lost.has(label))
  globalThis.aivoraHideText = () => {
    for (const element of [root, ...elements]) {
      const clipped = getComputedStyle(element).backgroundClip.includes("text")
      element.style.setProperty("-webkit-text-fill-color", "transparent", "important")
      element.style.setProperty("-webkit-text-stroke-color", "transparent", "important")
      if (clipped) element.style.setProperty("background", "none", "important")
    }
  }
  return findings
})()`
}

export const STYLE_SCRIPT = `(() => {
  const root = document.getElementById("aivora-root")
  const pen = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })
  const colors = new Map()
  const families = new Map()
  const note = (value, where) => {
    pen.clearRect(0, 0, 1, 1)
    pen.fillStyle = "#000"
    pen.fillStyle = value
    pen.fillRect(0, 0, 1, 1)
    const [red, green, blue, alpha] = pen.getImageData(0, 0, 1, 1).data
    if (alpha < 200) return
    const hex = "#" + [red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("").toUpperCase()
    if (!colors.has(hex)) colors.set(hex, where)
  }
  const drawn = new Set(["path", "circle", "rect", "line", "ellipse", "polygon", "polyline"])
  for (const element of [root, ...root.querySelectorAll("*")]) {
    const style = getComputedStyle(element)
    const box = element.getBoundingClientRect()
    if (box.width * box.height > 400) note(style.backgroundColor, "fondo")
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      if (Number.parseFloat(style["border" + side + "Width"]) >= 2) note(style["border" + side + "Color"], "borde")
    }
    if (drawn.has(element.tagName.toLowerCase())) {
      if (style.fill !== "none") note(style.fill, "dibujo")
      if (style.stroke !== "none") note(style.stroke, "dibujo")
    }
    const written = [...element.childNodes].find((node) => node.nodeType === 3 && node.data.trim() !== "")
    if (written === undefined) continue
    const name = style.fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, "")
    families.set(name, Math.max(families.get(name) ?? 0, Math.round(Number.parseFloat(style.fontSize))))
    note(style.webkitTextFillColor, "texto")
  }
  return { colors: [...colors].map(([hex, where]) => ({ hex, where })), families: [...families].map(([name, size]) => ({ name, size })) }
})()`

export const HIDE_TEXT = "aivoraHideText()"

export function contrastScript(
  withText: string,
  withoutText: string,
  palette: readonly string[] = [],
  faithful = false,
): string {
  const minLarge = faithful ? MIN_FAITHFUL_CONTRAST : MIN_LARGE_CONTRAST
  const min = faithful ? MIN_FAITHFUL_CONTRAST : MIN_CONTRAST
  return `(async () => {
  const pixelsOf = async (data) => {
    const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const pen = canvas.getContext("2d", { willReadFrequently: true })
    pen.drawImage(bitmap, 0, 0)
    return pen.getImageData(0, 0, bitmap.width, bitmap.height)
  }
  const shown = await pixelsOf(${JSON.stringify(withText)})
  const hidden = await pixelsOf(${JSON.stringify(withoutText)})
  const { width, height } = shown
  const palette = ${JSON.stringify(palette)}.map((hex) =>
    [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)))
  const branded = (data, at) => palette.some((color) =>
    color.every((part, index) => Math.abs(part - data[at + index]) <= ${PALETTE_REACH}))
  const linear = Array.from({ length: 256 }, (_, value) =>
    value <= 10 ? value / 3294 : ((value / 255 + 0.055) / 1.055) ** 2.4)
  const light = (data, at) =>
    0.2126 * linear[data[at]] + 0.7152 * linear[data[at + 1]] + 0.0722 * linear[data[at + 2]]
  const contrastOf = ([left, top, right, bottom]) => {
    const found = []
    for (let y = Math.max(0, Math.floor(top)); y < Math.min(height, Math.ceil(bottom)); y += 1) {
      for (let x = Math.max(0, Math.floor(left)); x < Math.min(width, Math.ceil(right)); x += 1) {
        const at = (y * width + x) * 4
        const change = Math.abs(shown.data[at] - hidden.data[at]) +
          Math.abs(shown.data[at + 1] - hidden.data[at + 1]) +
          Math.abs(shown.data[at + 2] - hidden.data[at + 2])
        if (change <= 6) continue
        const one = light(shown.data, at)
        const other = light(hidden.data, at)
        found.push({
          at,
          contrast: (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05),
        })
      }
    }
    if (found.length < 4) return { contrast: 1, usual: false }
    found.sort((one, other) => one.contrast - other.contrast)
    const { at, contrast } = found[Math.floor(found.length * 0.9)]
    return { contrast, usual: branded(shown.data, at) && branded(hidden.data, at) }
  }
  const worst = new Map()
  for (const { label, letters, large } of aivoraWords) {
    for (const letter of letters) {
      const { contrast, usual } = contrastOf(letter.area)
      const needed = large || usual ? ${minLarge} : ${min}
      if (contrast >= needed) continue
      if (contrast < (worst.get(label)?.contrast ?? Infinity)) worst.set(label, { contrast, needed })
    }
  }
  return [...worst].map(([label, { contrast, needed }]) => contrast < 1.05
    ? "El texto " + label + " no se ve, o algo lo tapa."
    : "El texto " + label + " tiene poco contraste con su fondo: " + contrast.toFixed(1) + " y necesita " + needed + ".")
})()`
}
