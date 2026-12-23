/** The chord draft is free text ("Em C G D"); these keep edits to it predictable. */
export const splitChords = (text: string): string[] => text.split(/[\s,|]+/).filter(Boolean)

/** Replace the chord at `index`, keeping separators and spacing of the rest exactly as typed. */
export function replaceChord(text: string, index: number, symbol: string): string {
  let i = -1
  return text.replace(/[^\s,|]+/g, (tok) => (++i === index ? symbol : tok))
}
