import raw from './spirits.json'
import type { Word } from '@/core/types'
import { WORDS } from './words'

/** 造型疊在大字靈身上的位置 */
export type Slot = 'head' | 'hand' | 'shoulder' | 'left' | 'right' | 'float'
export const SLOTS: Slot[] = ['head', 'hand', 'shoulder', 'left', 'right', 'float']

export interface Special { word: Word; slot: Slot; img: string }
export interface Spirit {
  id: string
  name: string
  themes: string[]
  words: Word[]
  specials: Special[]
}

const base = import.meta.env.BASE_URL + 'camp/'
export const campImg = (k: string): string => base + k + '.webp'
export const stageImg = (id: string, s: number | 'm' | 'x'): string => campImg(`s-${id}-${s}`)

type RawSpirit = { id: string; name: string; themes: string[]; specials: { word: string; slot: Slot }[] }

/** 20 隻主題大字靈（src/data/spirits.json）。特色字照題庫找；同拼法兩個字時挑同主題那個。 */
export const SPIRITS: Spirit[] = (raw as { spirits: RawSpirit[] }).spirits.map((s) => {
  const words = WORDS.filter((w) => s.themes.includes(w.theme))
  return {
    id: s.id, name: s.name, themes: s.themes, words,
    specials: s.specials.map((x) => ({
      word: words.find((w) => w.word === x.word)!,
      slot: x.slot,
      img: campImg(`i-${s.id}-${x.word.replace(/ /g, '_')}`),
    })).filter((x) => x.word),
  }
})

export const SPIRIT_OF_THEME: Map<string, Spirit> = new Map(SPIRITS.flatMap((s) => s.themes.map((t) => [t, s] as const)))
