import type { AnswerEvent, Skill, Word } from './types'

/**
 * 錯字訓練營（2026-12-23，Chuck「開工吧」；設計見評估文件「錯字訓練營」「字靈怎麼設計」）。
 *
 * 練熟＝同一個字、同一種題型，**不同天**答對 3 次，中間答錯就從 0 重來。
 * 塔防、拔河、訓練營答的都算（資料庫觸發器 camp_mastery_on_answer 記，見 supabase/guardian_camp.sql），
 * 所以沒錯字的孩子打塔防也會一隻隻收服字靈。
 *
 * 一個字「練熟了」＝認字或聽音任一種練熟；「金色」＝會考的題型全部練熟（拼字只有 spell 的字才算）。
 */

export interface CampRow {
  wordId: number
  skill: Skill
  okDays: number
  wrong: number
  mastered: boolean
  /** 今天已經答對算過一天了（今天再答對不會多算） */
  today: boolean
}

export const NEED_DAYS = 3

/** 臺灣日期 yyyy-mm-dd */
export function twDay(t: number): string {
  return new Date(t + 8 * 3600_000).toISOString().slice(0, 10)
}

/** 本機版：把事件跑一遍，跟資料庫觸發器同一套規則。 */
export function campFromEvents(events: AnswerEvent[], now = Date.now()): CampRow[] {
  const m = new Map<string, CampRow & { last: string | null }>()
  const today = twDay(now)
  for (const e of [...events].sort((a, b) => a.at - b.at)) {
    const k = e.wordId + ':' + e.skill
    let r = m.get(k)
    if (!r) m.set(k, (r = { wordId: e.wordId, skill: e.skill, okDays: 0, wrong: 0, mastered: false, today: false, last: null }))
    if (!e.correct) { r.okDays = 0; r.last = null; r.wrong++; continue }
    const d = twDay(e.at)
    if (r.last !== d) { r.okDays = Math.min(99, r.okDays + 1); r.last = d }
    if (r.okDays >= NEED_DAYS) r.mastered = true
  }
  return [...m.values()].map(({ last, ...r }) => ({ ...r, today: last === today }))
}

/** 一個字三種題型的狀況 */
export interface WordCamp {
  word: Word
  rows: Partial<Record<Skill, CampRow>>
  /** 還沒練熟、而且錯過的題型（封印字靈的原因） */
  weak: Skill[]
  mastered: boolean
  gold: boolean
}

export const SKILLS: Skill[] = ['recognize', 'listen', 'spell']
export const SKILL_NAME: Record<Skill, string> = { recognize: '認字', listen: '聽音', spell: '拼字' }

export function skillsOf(w: Word): Skill[] {
  return w.spell ? SKILLS : ['recognize', 'listen']
}

export class CampBook {
  readonly byWord = new Map<number, WordCamp>()
  constructor(rows: CampRow[], words: Map<number, Word>) {
    for (const r of rows) {
      const w = words.get(r.wordId); if (!w) continue
      let c = this.byWord.get(r.wordId)
      if (!c) this.byWord.set(r.wordId, (c = { word: w, rows: {}, weak: [], mastered: false, gold: false }))
      c.rows[r.skill] = r
    }
    for (const c of this.byWord.values()) {
      const R = c.rows
      c.weak = SKILLS.filter((s) => R[s] && R[s]!.wrong > 0 && !R[s]!.mastered)
      c.mastered = !!(R.recognize?.mastered || R.listen?.mastered)
      c.gold = skillsOf(c.word).every((s) => R[s]?.mastered)
    }
  }
  get(id: number): WordCamp | undefined { return this.byWord.get(id) }
  isMastered(id: number): boolean { return !!this.byWord.get(id)?.mastered }
  isGold(id: number): boolean { return !!this.byWord.get(id)?.gold }
  /** 錯字（封印字靈）：有錯過、那一種還沒練熟 */
  weakWords(): WordCamp[] { return [...this.byWord.values()].filter((c) => c.weak.length) }
  masteredCount(): number { let n = 0; for (const c of this.byWord.values()) if (c.mastered) n++; return n }
  goldCount(): number { let n = 0; for (const c of this.byWord.values()) if (c.gold) n++; return n }
}

/** 一題：哪個字、考哪一種 */
export interface Drill { word: Word; skill: Skill }

/**
 * 錯字的優先順序：快練熟的先（已經有 1、2 天，今天還沒算），再來錯得多的。
 * 今天已經算過一天的放最後——今天再對也不會多算，孩子會以為練了沒用。
 */
export function weakScore(c: WordCamp, s: Skill): number {
  const r = c.rows[s]; if (!r) return 0
  return (r.today ? -100 : 0) + r.okDays * 10 + Math.min(r.wrong, 9)
}

export function pickWeak(list: WordCamp[], skill: Skill | null, n = 10): Drill[] {
  const out: { d: Drill; v: number }[] = []
  for (const c of list) {
    const ss = skill ? c.weak.filter((s) => s === skill) : c.weak
    if (!ss.length) continue
    const s = ss.reduce((a, b) => (weakScore(c, b) > weakScore(c, a) ? b : a))
    out.push({ d: { word: c.word, skill: s }, v: weakScore(c, s) })
  }
  return out.sort((a, b) => b.v - a.v).slice(0, n).map((x) => x.d)
}

/** 大字靈五階：蛋 → 幼 → 小 → 中 → 大（王冠） */
export const STAGE_NAME = ['蛋', '幼年', '少年', '成年', '王者']

/** 第幾階要練熟幾個字。N＝這隻大字靈的字數 */
export function stageNeeds(n: number): number[] {
  return [0, 1, Math.ceil(n * 0.1), Math.ceil(n * 0.3), Math.ceil(n * 0.6)].map((x, i, a) => (i ? Math.max(x, a[i - 1] + 1) : x))
}
/** stage 0＝蛋（還沒練熟任何字）… 4＝王者；王冠要全部練熟 */
export function stageOf(done: number, n: number): number {
  const need = stageNeeds(n); let s = 0
  for (let i = 1; i < need.length; i++) if (done >= need[i]) s = i
  return s
}

/** 英雄訓練等級：看練熟的字總數 */
export const TRAIN_STEPS = [0, 5, 15, 30, 50, 80, 120, 170, 230, 300, 400, 520, 660, 820, 1000, 1250, 1500, 1750, 2004]
export function trainLevel(mastered: number): { lv: number; cur: number; next: number | null } {
  let lv = 1
  for (let i = 1; i < TRAIN_STEPS.length; i++) if (mastered >= TRAIN_STEPS[i]) lv = i + 1
  return { lv, cur: TRAIN_STEPS[lv - 1], next: TRAIN_STEPS[lv] ?? null }
}

export function shuffle<T>(a: T[], rnd = Math.random): T[] {
  const b = [...a]
  for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]] }
  return b
}
