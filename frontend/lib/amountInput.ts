import { parseEther } from 'viem'

// Normalizes a typed amount, or returns null to keep the previous value. A comma is accepted as the
// decimal separator, and when both kinds appear the last one is the decimal point. Anything else, or
// more than 9 digits on either side, is refused rather than silently rewritten.
export function sanitizeDecimalInput(raw: string): string | null {
  const value = raw.replace(/\s/g, '')
  if (/[^0-9.,]/.test(value)) return null
  const separators = value.match(/[.,]/g) ?? []
  let normalized = value
  if (separators.length) {
    const decimal = separators[separators.length - 1]
    const thousands = decimal === '.' ? ',' : '.'
    if (separators.filter(c => c === decimal).length > 1) return null
    normalized = value.split(thousands).join('').replace(decimal, '.')
  }
  const [intPart, fracPart] = normalized.split('.')
  if ((intPart ?? '').length > 9 || (fracPart ?? '').length > 9) return null
  return normalized
}

// Parses what the sanitizer lets through, including ".1" and "1.", to wei. 0n on anything invalid.
export function parseEthInput(value: string): bigint {
  if (!value) return 0n
  let v = value.startsWith('.') ? `0${value}` : value
  if (v.endsWith('.')) v = v.slice(0, -1)
  if (!v) return 0n
  try { return parseEther(v) } catch { return 0n }
}
