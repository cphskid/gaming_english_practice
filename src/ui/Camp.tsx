import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CampBook, NEED_DAYS, SKILL_NAME, STAGE_NAME, pickWeak, shuffle, skillsOf, stageNeeds, stageOf, trainLevel,
  type CampRow, type Drill, type WordCamp,
} from '@/core/camp'
import { Session } from '@/core/session'
import type { LevelProgress, Skill, Student, Word } from '@/core/types'
import type { WordStat } from '@/core/wordStat'
import { STAGES } from '@/data/levels'
import { SLOTS, SPIRITS, SPIRIT_OF_THEME, campImg, stageImg, type Slot, type Spirit } from '@/data/spirits'
import { WORDS, WORDS_BY_ID, wordsOfLevel } from '@/data/words'
import { repo } from '@/net'
import './camp.css'

/**
 * 錯字訓練營（2026-12-23）。三種練法：聽音、認字、拼字；練熟（不同天答對 3 次）的字會收服字靈，
 * 主題大字靈跟著長大、特色字靈讓大字靈多一樣造型。規則見 core/camp.ts。
 */

const ROUND = 10
/** 自己挑：只列最該練的這幾個，免得一大串要勾 */
const PICK_LIST = 30

type View =
  | { k: 'home' } | { k: 'chapter' } | { k: 'theme' } | { k: 'pick' }
  | { k: 'spirit'; id: string }
  | { k: 'play'; drills: Drill[]; title: string }
  | { k: 'result'; res: RoundResult }

interface RoundResult {
  title: string
  items: { d: Drill; ok: boolean }[]
  coins: number | null
  before: CampBook
  after: CampBook
}

// ------------------------------------------------------------------ 念字（同塔防：Firefox 連念會吞字）
let speakSeq = 0
function speak(t: string) {
  if (!('speechSynthesis' in window)) return
  const my = ++speakSeq
  const go = () => {
    if (my !== speakSeq) return
    try {
      const u = new SpeechSynthesisUtterance(t)
      u.lang = 'en-US'; u.rate = 0.8
      speechSynthesis.speak(u)
      if (speechSynthesis.paused) speechSynthesis.resume()
    } catch { /* 念不出來就算了 */ }
  }
  try {
    if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); window.setTimeout(go, 150) } else go()
  } catch { /* 念不出來就算了 */ }
}

// ------------------------------------------------------------------ 穿戴
type Wear = Partial<Record<Slot, number>>
const wearKey = (id: string) => 'camp-wear-' + id
function loadWear(id: string): Wear {
  try { return JSON.parse(localStorage.getItem(wearKey(id)) || '{}') } catch { return {} }
}
/** 每個位置戴哪一個：自己選過的優先，沒選過就戴第一個收服的 */
function wearOf(sp: Spirit, book: CampBook, mine: Wear): Partial<Record<Slot, Spirit['specials'][number]>> {
  const out: Partial<Record<Slot, Spirit['specials'][number]>> = {}
  for (const slot of SLOTS) {
    const got = sp.specials.filter((x) => x.slot === slot && book.isMastered(x.word.id))
    if (!got.length) continue
    const want = mine[slot]
    if (want === -1) continue
    out[slot] = got.find((x) => x.word.id === want) ?? got[0]
  }
  return out
}

export function spiritProgress(sp: Spirit, book: CampBook) {
  const n = sp.words.length
  let done = 0, weak = 0
  for (const w of sp.words) {
    const c = book.get(w.id)
    if (c?.mastered) done++
    if (c?.weak.length) weak++
  }
  const stage = stageOf(done, n)
  const need = stageNeeds(n)
  return { n, done, weak, stage, crown: done >= n, next: stage < 4 ? need[stage + 1] - done : n - done }
}

/** 一隻大字靈＋身上的造型 */
function SpiritBody({ sp, book, size, wear }: { sp: Spirit; book: CampBook; size: number; wear?: Wear }) {
  const p = spiritProgress(sp, book)
  const on = wearOf(sp, book, wear ?? loadWear(sp.id))
  const h = [0.5, 0.62, 0.74, 0.87, 1][p.stage]
  return (
    <span className="cp-body" style={{ width: size, height: size }}>
      <span className={'cp-fig st' + p.stage} style={{ height: size * h * 0.82 }}>
        <img className="cp-main" src={stageImg(sp.id, p.stage)} alt="" />
        {SLOTS.map((s) => on[s] && (
          <img key={s} className={'cp-wear ' + s + (book.isGold(on[s]!.word.id) ? ' gold' : '')} src={on[s]!.img} alt=""
            style={{ width: size * (s === 'head' ? 0.26 : 0.22) }} />
        ))}
        {p.crown && !on.head && <img className="cp-wear head crown" src={campImg('crown')} alt="" style={{ width: size * 0.26 }} />}
      </span>
    </span>
  )
}

// ------------------------------------------------------------------ 主畫面
export function Camp({ student, stat, progress, onBack, onChanged }: {
  student: Student
  stat: WordStat
  progress: Map<string, LevelProgress>
  onBack: () => void
  /** 練完一輪：答題紀錄寫進去了，App 要重讀掌握度與時光幣 */
  onChanged: () => void
}) {
  const [rows, setRows] = useState<CampRow[] | null>(null)
  const [err, setErr] = useState(false)
  const [view, setView] = useState<View>({ k: 'home' })
  const load = () => repo.campState(student.id).then((r) => { setRows(r); setErr(false); return r })
  useEffect(() => { void load().catch(() => setErr(true)) }, [student.id])
  const book = useMemo(() => new CampBook(rows ?? [], WORDS_BY_ID), [rows])

  const weak = useMemo(() => book.weakWords(), [book])
  const played = useMemo(() => STAGES.filter((st) => st.levels.some((l) => progress.has(l.id))), [progress])

  // ---------------------------------------------------------------- 各種練法要練哪些字
  const today = useMemo<Drill[]>(() => {
    const out = pickWeak(weak, null, ROUND)
    if (out.length >= ROUND) return out
    // 沒錯字（或不夠）：拿「答對過、還沒練熟、今天還沒算」的字補——強的孩子也有字靈可以收
    const have = new Set(out.map((d) => d.word.id))
    const more: { d: Drill; v: number }[] = []
    for (const c of book.byWord.values()) {
      if (have.has(c.word.id) || c.mastered || c.weak.length) continue
      for (const s of ['recognize', 'listen'] as Skill[]) {
        const r = c.rows[s]
        if (r && !r.today && r.okDays > 0) { more.push({ d: { word: c.word, skill: s }, v: r.okDays }); break }
      }
    }
    more.sort((a, b) => b.v - a.v)
    return [...out, ...more.slice(0, ROUND - out.length).map((x) => x.d)]
  }, [book, weak])
  const bySkill = (s: Skill) => pickWeak(weak, s, ROUND)
  const spellChallenge = useMemo<Drill[]>(() => {
    // 拼字沒錯字：拿認字、聽音會了（或錯過）、拼字還沒練熟的字來練拼
    const list = [...book.byWord.values()].filter((c) => c.word.spell && !c.rows.spell?.mastered && !c.rows.spell?.today
      && (c.mastered || c.weak.length))
    return shuffle(list).slice(0, ROUND).map((c) => ({ word: c.word, skill: 'spell' as Skill }))
  }, [book])
  const goldList = useMemo<Drill[]>(() => {
    const out: Drill[] = []
    for (const c of book.byWord.values()) {
      if (!c.mastered || c.gold) continue
      const miss = skillsOf(c.word).filter((s) => !c.rows[s]?.mastered && !c.rows[s]?.today)
      if (!miss.length) continue
      out.push({ word: c.word, skill: miss.includes('spell') ? 'spell' : miss[0] })
    }
    return shuffle(out).slice(0, ROUND)
  }, [book])
  const chapterWeak = (words: Word[]) => {
    const ids = new Set(words.map((w) => w.id))
    return weak.filter((c) => ids.has(c.word.id))
  }

  const start = (drills: Drill[], title: string) => { if (drills.length) setView({ k: 'play', drills, title }) }

  if (!rows) {
    return (
      <div className="screen kr camp">
        <CampTop title="訓練營" onBack={onBack} />
        <p className="cp-wait">{err ? '訓練營讀不到，等一下再試試' : '訓練營準備中…'}</p>
        {err && <button className="btn" onClick={() => void load().catch(() => setErr(true))}>再試一次</button>}
      </div>
    )
  }

  if (view.k === 'play') {
    return (
      <Round drills={view.drills} title={view.title} student={student} stat={stat}
        onQuit={() => setView({ k: 'home' })}
        onDone={async (items, sessionId, n) => {
          const before = book
          let coins: number | null = null
          if (n >= 5) coins = (await repo.campFinish(sessionId).catch(() => ({ coins: 0 }))).coins
          const fresh = await load().catch(() => rows)
          onChanged()
          setView({ k: 'result', res: { title: view.title, items, coins, before, after: new CampBook(fresh ?? [], WORDS_BY_ID) } })
        }} />
    )
  }
  if (view.k === 'result') return <Result res={view.res} onBack={() => setView({ k: 'home' })} />
  if (view.k === 'spirit') {
    const sp = SPIRITS.find((s) => s.id === view.id)!
    return <SpiritPage sp={sp} book={book} onBack={() => setView({ k: 'home' })}
      onTrain={() => start(pickWeak(chapterWeak(sp.words), null, ROUND), sp.name + '的錯字')} />
  }

  if (view.k === 'chapter') {
    return (
      <div className="screen kr camp">
        <CampTop title="依章節" onBack={() => setView({ k: 'home' })} back="訓練營" />
        <div className="kr-body cp-list">
          {!played.length && <p className="cp-wait">先去地圖打一關，打過的章節會出現在這裡</p>}
          {played.map((st) => {
            const words = st.levels.flatMap((l) => wordsOfLevel(l))
            const list = chapterWeak(words)
            return (
              <button key={st.no} className="kr-card cp-row" disabled={!list.length}
                onClick={() => start(pickWeak(list, null, ROUND), st.name)}>
                <b>{st.name}</b>
                <span className="cp-tag">{list.length ? `${list.length} 個錯字` : '沒有錯字'}</span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  if (view.k === 'theme') {
    return (
      <div className="screen kr camp">
        <CampTop title="依主題" onBack={() => setView({ k: 'home' })} back="訓練營" />
        <div className="kr-body cp-grid">
          {SPIRITS.map((sp) => {
            const list = chapterWeak(sp.words)
            return (
              <button key={sp.id} className="kr-card cp-sp" disabled={!list.length}
                onClick={() => start(pickWeak(list, null, ROUND), sp.name + '的錯字')}>
                <SpiritBody sp={sp} book={book} size={84} />
                <b>{sp.name}</b>
                <span className="cp-tag">{list.length ? `${list.length} 個錯字` : '沒有錯字'}</span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  if (view.k === 'pick') return <Pick weak={weak} onBack={() => setView({ k: 'home' })} onStart={(d) => start(d, '自己挑')} />

  // ---------------------------------------------------------------- 首頁
  const mastered = book.masteredCount()
  const tl = trainLevel(mastered)
  const spellWeak = bySkill('spell')
  const cards: { id: string; ic: string; name: string; sub: string; drills: Drill[] | null; go?: () => void }[] = [
    { id: 'today', ic: '⭐', name: '今天推薦', sub: today.length ? `${today.length} 個字` : '今天都練過了', drills: today },
    { id: 'chapter', ic: '🗺️', name: '依章節', sub: played.length ? `${played.length} 章可以選` : '還沒打過關', drills: null, go: () => setView({ k: 'chapter' }) },
    { id: 'recognize', ic: '👀', name: '認字錯最多', sub: `${bySkill('recognize').length} 個`, drills: bySkill('recognize') },
    { id: 'listen', ic: '👂', name: '聽音錯最多', sub: `${bySkill('listen').length} 個`, drills: bySkill('listen') },
    spellWeak.length
      ? { id: 'spell', ic: '✏️', name: '拼字錯最多', sub: `${spellWeak.length} 個`, drills: spellWeak }
      : { id: 'spell', ic: '✏️', name: '拼字挑戰', sub: spellChallenge.length ? '把會的字拼出來' : '還沒有字可以拼', drills: spellChallenge },
    { id: 'theme', ic: '🧩', name: '依主題', sub: weak.length ? '挑一隻字靈' : '沒有錯字', drills: null, go: weak.length ? () => setView({ k: 'theme' }) : undefined },
    { id: 'pick', ic: '✋', name: '自己挑', sub: weak.length ? `最該練的 ${Math.min(PICK_LIST, weak.length)} 個` : '沒有錯字', drills: null, go: weak.length ? () => setView({ k: 'pick' }) : undefined },
    { id: 'gold', ic: '🏅', name: '金色挑戰', sub: goldList.length ? '三種都會變金色' : '先練熟幾個字', drills: goldList },
  ]
  return (
    <div className="screen kr camp">
      <CampTop title="訓練營" onBack={onBack} />
      <div className="kr-body">
        <div className="kr-card cp-head">
          <div className="cp-lv"><small>訓練等級</small><b>Lv.{tl.lv}</b></div>
          <div className="cp-bar">
            <i style={{ width: tl.next ? `${((mastered - tl.cur) / (tl.next - tl.cur)) * 100}%` : '100%' }} />
            <span>{tl.next ? `再練熟 ${tl.next - mastered} 個字升級` : '最高等級！'}</span>
          </div>
          <div className="cp-nums">
            <span><b>{weak.length}</b>封印字靈</span>
            <span><b>{mastered}</b>收服</span>
            <span><b>{book.goldCount()}</b>金色</span>
          </div>
        </div>
        <p className="cp-tip">同一個字<b>不同天</b>答對 {NEED_DAYS} 次就練熟，封印的字靈會被救出來。每天第一輪練完（至少 5 題）送時光幣。</p>
        <div className="cp-modes">
          {cards.map((c) => {
            const go = c.go ?? (c.drills?.length ? () => start(c.drills!, c.name) : undefined)
            return (
              <button key={c.id} className={'kr-card cp-mode m-' + c.id} disabled={!go} onClick={go}>
                <span className="ic" aria-hidden>{c.ic}</span><b>{c.name}</b><small>{c.sub}</small>
              </button>
            )
          })}
        </div>
        <h3 className="cp-h">字靈圖鑑</h3>
        <div className="cp-grid">
          {SPIRITS.map((sp) => {
            const p = spiritProgress(sp, book)
            return (
              <button key={sp.id} className="kr-card cp-sp" onClick={() => setView({ k: 'spirit', id: sp.id })}>
                <SpiritBody sp={sp} book={book} size={84} />
                <b>{sp.name}</b>
                <span className="cp-mini"><i style={{ width: `${(p.done / p.n) * 100}%` }} /></span>
                <small>{p.done}/{p.n}{p.weak ? ` · 封印 ${p.weak}` : ''}</small>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function CampTop({ title, onBack, back = '回地圖' }: { title: string; onBack: () => void; back?: string }) {
  return (
    <div className="kr-top">
      <img className="kr-badge" src={campImg('btn-camp')} alt="" />
      <h2>{title}</h2>
      <span className="spacer" />
      <button className="kr-back" onClick={onBack}>{back}</button>
    </div>
  )
}

// ------------------------------------------------------------------ 自己挑
function Pick({ weak, onBack, onStart }: { weak: WordCamp[]; onBack: () => void; onStart: (d: Drill[]) => void }) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<Drill[]>([])
  const top = useMemo(() => pickWeak(weak, null, weak.length), [weak])
  const shown = q.trim()
    ? top.filter((d) => d.word.word.toLowerCase().includes(q.trim().toLowerCase()) || d.word.zh.includes(q.trim()))
    : top.slice(0, PICK_LIST)
  const toggle = (d: Drill) => {
    const has = sel.some((x) => x.word.id === d.word.id)
    const next = has ? sel.filter((x) => x.word.id !== d.word.id) : [...sel, d]
    setSel(next)
    if (!has && next.length >= ROUND) onStart(next)
  }
  return (
    <div className="screen kr camp">
      <CampTop title="自己挑" onBack={onBack} back="訓練營" />
      <div className="kr-body">
        <div className="cp-pickbar">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="找字（英文或中文）" />
          <button className="btn" disabled={!sel.length} onClick={() => onStart(sel)}>開始（{sel.length}/{ROUND}）</button>
        </div>
        <div className="cp-picks">
          {shown.map((d) => (
            <button key={d.word.id} className={'kr-card cp-pk' + (sel.some((x) => x.word.id === d.word.id) ? ' on' : '')} onClick={() => toggle(d)}>
              <b>{d.word.word}</b><small>{d.word.zh}</small><span className="cp-tag">{SKILL_NAME[d.skill]}</span>
            </button>
          ))}
          {!shown.length && <p className="cp-wait">找不到這個字（只列封印中的錯字）</p>}
        </div>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ 一輪練習
interface Q { d: Drill; opts?: string[]; retry: boolean }

function others(w: Word, n: number, key: (x: Word) => string): string[] {
  const same = shuffle(WORDS.filter((x) => x.theme === w.theme && x.id !== w.id))
  const rest = shuffle(WORDS.filter((x) => x.theme !== w.theme && Math.abs(x.level - w.level) <= 1)).slice(0, 40)
  const out: string[] = []
  for (const x of [...same, ...rest]) {
    const k = key(x)
    if (k !== key(w) && !out.includes(k)) out.push(k)
    if (out.length >= n) break
  }
  return out
}
function makeQ(d: Drill, retry = false): Q {
  if (d.skill === 'recognize') return { d, retry, opts: shuffle([d.word.zh, ...others(d.word, 3, (x) => x.zh)]) }
  if (d.skill === 'listen') return { d, retry, opts: shuffle([d.word.word, ...others(d.word, 3, (x) => x.word.toLowerCase())]) }
  return { d, retry }
}

function Round({ drills, title, student, stat, onQuit, onDone }: {
  drills: Drill[]; title: string; student: Student; stat: WordStat
  onQuit: () => void
  onDone: (items: { d: Drill; ok: boolean }[], sessionId: string, n: number) => Promise<void>
}) {
  const session = useMemo(() => new Session({
    mode: 'solo', gameId: 'camp', level: null,
    participants: [{ studentId: student.id, nickname: student.nickname }],
    wordsById: WORDS_BY_ID, stat,
  }), [])
  const [queue, setQueue] = useState<Q[]>(() => drills.map((d) => makeQ(d)))
  const [i, setI] = useState(0)
  const [fb, setFb] = useState<{ ok: boolean; pick?: string } | null>(null)
  const [saving, setSaving] = useState<null | 'busy' | 'err'>(null)
  const firstTry = useRef(new Map<number, boolean>())
  const combo = useRef(0)
  const t0 = useRef(Date.now())
  const q = queue[i]

  useEffect(() => {
    t0.current = Date.now()
    if (q && q.d.skill === 'listen') speak(q.d.word.word)
  }, [i])

  const answer = (ok: boolean, pick?: string) => {
    if (fb || !q) return
    session.report(student.id, { wordId: q.d.word.id, skill: q.d.skill, correct: ok, ms: Date.now() - t0.current, combo: combo.current })
    combo.current = ok ? combo.current + 1 : 0
    if (!firstTry.current.has(q.d.word.id)) firstTry.current.set(q.d.word.id, ok)
    if (!ok && !q.retry) setQueue((qs) => [...qs, makeQ(q.d, true)])
    setFb({ ok, pick })
    if (q.d.skill !== 'listen' || ok) speak(q.d.word.word)
    if (ok) window.setTimeout(next, 900)
  }
  const next = () => { setFb(null); setI((x) => x + 1) }

  const finish = async () => {
    const r = session.finish({ win: true, survival: 1, detail: title })
    setSaving('busy')
    try {
      if (r.events.length) await repo.appendEvents(r.events)
      await onDone(drills.map((d) => ({ d, ok: !!firstTry.current.get(d.word.id) })).filter((x) => firstTry.current.has(x.d.word.id)),
        session.id, r.events.length)
    } catch { setSaving('err') }
  }
  useEffect(() => { if (i >= queue.length && !saving) void finish() }, [i])

  if (!q || saving) {
    return (
      <div className="screen kr camp">
        <p className="cp-wait">{saving === 'err' ? '存檔失敗，網路好像不穩' : '結算中…'}</p>
        {saving === 'err' && <button className="btn" onClick={() => void finish()}>再試一次</button>}
      </div>
    )
  }
  const w = q.d.word
  return (
    <div className="screen kr camp cp-play">
      <div className="kr-top">
        <img className="kr-badge" src={campImg('btn-camp')} alt="" />
        <h2>{title}</h2>
        <span className="cp-count">{Math.min(i + 1, queue.length)} / {queue.length}</span>
        <span className="spacer" />
        <button className="kr-back" onClick={() => (session.finish({ win: false, survival: 0, detail: '' }).events.length ? void finish() : onQuit())}>
          {firstTry.current.size ? '先練到這裡' : '離開'}
        </button>
      </div>
      <div className="cp-stage">
        <div className={'kr-card cp-q s-' + q.d.skill + (fb ? (fb.ok ? ' ok' : ' no') : '')}>
          <span className="cp-skill">{SKILL_NAME[q.d.skill]}{q.retry ? ' · 再一次' : ''}</span>
          {q.d.skill === 'recognize' && (
            <>
              <button className="cp-word" onClick={() => speak(w.word)}>{w.word} <span aria-hidden>🔊</span></button>
              <p className="cp-ask">是什麼意思？</p>
            </>
          )}
          {q.d.skill === 'listen' && (
            <>
              <button className="cp-ear" onClick={() => speak(w.word)} aria-label="再聽一次">🔊</button>
              <p className="cp-ask">聽到的是哪個字？</p>
            </>
          )}
          {q.d.skill === 'spell' && <Spell key={i} w={w} locked={!!fb} onDone={(ok) => answer(ok)} />}
          {q.opts && (
            <div className="cp-opts">
              {q.opts.map((o) => {
                const right = q.d.skill === 'recognize' ? o === w.zh : o === w.word
                const cls = fb ? (right ? ' right' : fb.pick === o ? ' wrong' : ' dim') : ''
                return <button key={o} className={'cp-opt' + cls} onClick={() => answer(right, o)}>{o}</button>
              })}
            </div>
          )}
          {fb && !fb.ok && (
            <div className="cp-fix">
              <span>{w.emoji ? w.emoji + ' ' : ''}<b>{w.word}</b>＝{w.zh}</span>
              <button className="btn" onClick={next}>記住了</button>
            </div>
          )}
          {fb?.ok && <div className="cp-good">答對了！</div>}
        </div>
      </div>
    </div>
  )
}

/** 拼字：照順序點字母。字裡的空白、連字號直接給。點錯一次這題就算錯，但還是要拼完。 */
function Spell({ w, locked, onDone }: { w: Word; locked: boolean; onDone: (ok: boolean) => void }) {
  const target = w.word
  const letters = useMemo(() => {
    const ls = [...target].filter((c) => /[a-z]/i.test(c)).map((c) => c.toLowerCase())
    const pool = 'abcdefghijklmnopqrstuvwxyz'.split('').filter((c) => !ls.includes(c))
    const extra = shuffle(pool).slice(0, Math.min(3, Math.max(2, Math.ceil(ls.length / 3))))
    return shuffle([...ls, ...extra]).map((c, k) => ({ c, k }))
  }, [target])
  const [pos, setPos] = useState(() => skip(0))
  const [used, setUsed] = useState<number[]>([])
  const [miss, setMiss] = useState(false)
  const [shake, setShake] = useState(-1)
  function skip(p: number) { while (p < target.length && !/[a-z]/i.test(target[p])) p++; return p }
  const tap = (t: { c: string; k: number }) => {
    if (locked || used.includes(t.k) || pos >= target.length) return
    if (t.c === target[pos].toLowerCase()) {
      const np = skip(pos + 1)
      setUsed((u) => [...u, t.k]); setPos(np)
      if (np >= target.length) onDone(!miss)
    } else {
      setMiss(true); setShake(t.k); window.setTimeout(() => setShake(-1), 400)
    }
  }
  return (
    <>
      <p className="cp-hint">{w.emoji ? <span className="em">{w.emoji}</span> : null}{w.zh}
        <button className="cp-say" onClick={() => speak(w.word)} aria-label="聽發音">🔊</button></p>
      <div className="cp-slots">
        {[...target].map((c, k) => /[a-z]/i.test(c)
          ? <span key={k} className={'cp-slot' + (k < pos ? ' on' : '') + (k === pos ? ' cur' : '')}>{k < pos ? c : ''}</span>
          : <span key={k} className="cp-gap">{c === ' ' ? '' : c}</span>)}
      </div>
      <div className="cp-tiles">
        {letters.map((t) => (
          <button key={t.k} className={'cp-tile' + (used.includes(t.k) ? ' used' : '') + (shake === t.k ? ' shake' : '')}
            disabled={used.includes(t.k)} onClick={() => tap(t)}>{t.c}</button>
        ))}
      </div>
    </>
  )
}

// ------------------------------------------------------------------ 結算
function Result({ res, onBack }: { res: RoundResult; onBack: () => void }) {
  const { items, before, after } = res
  const ok = items.filter((x) => x.ok).length
  const freed = items.filter((x) => !before.isMastered(x.d.word.id) && after.isMastered(x.d.word.id))
  const golden = items.filter((x) => !before.isGold(x.d.word.id) && after.isGold(x.d.word.id))
  const grew = SPIRITS.filter((sp) => spiritProgress(sp, after).stage > spiritProgress(sp, before).stage)
  const items2 = SPIRITS.flatMap((sp) => sp.specials.filter((x) => !before.isMastered(x.word.id) && after.isMastered(x.word.id)).map((x) => ({ sp, x })))
  return (
    <div className="screen kr camp">
      <CampTop title="練完了！" onBack={onBack} back="回訓練營" />
      <div className="kr-body">
        <div className="kr-card cp-res">
          <b className="cp-big">{res.title}：第一次就答對 {ok} / {items.length}</b>
          {res.coins ? <p className="cp-coin">今天的訓練獎勵 時光幣 +{res.coins}</p>
            : res.coins === 0 ? <p className="cp-sub">今天的訓練獎勵已經拿過了，練熟的字靈照樣收服</p>
            : <p className="cp-sub">一輪答滿 5 題，每天第一輪會送時光幣</p>}
        </div>
        {(grew.length > 0 || items2.length > 0) && (
          <div className="kr-card cp-res cp-wow">
            {grew.map((sp) => (
              <div key={sp.id} className="cp-grow">
                <SpiritBody sp={sp} book={after} size={130} />
                <b>{sp.name}長大了！（{STAGE_NAME[spiritProgress(sp, after).stage]}）</b>
              </div>
            ))}
            {items2.map(({ sp, x }) => (
              <div key={x.word.id} className="cp-grow">
                <img src={x.img} alt="" className="cp-newitem" />
                <b>{sp.name}拿到新造型：{x.word.word}</b>
              </div>
            ))}
          </div>
        )}
        {freed.length > 0 && <p className="cp-tip">收服 {freed.length} 隻字靈{golden.length ? `，${golden.length} 個字變金色` : ''}！</p>}
        <div className="cp-words">
          {items.map(({ d, ok }) => {
            const c = after.get(d.word.id); const r = c?.rows[d.skill]
            const m = !!r?.mastered
            return (
              <div key={d.word.id} className={'kr-card cp-wd' + (m ? ' done' : '')}>
                <span className="cp-mark">{ok ? '⭕' : '❌'}</span>
                <b>{d.word.word}</b><small>{d.word.zh} · {SKILL_NAME[d.skill]}</small>
                <span className="cp-days" aria-label={`練熟進度 ${r?.okDays ?? 0}/${NEED_DAYS}`}>
                  {m ? '練熟！' : [0, 1, 2].map((k) => <i key={k} className={k < Math.min(r?.okDays ?? 0, NEED_DAYS) ? 'on' : ''} />)}
                </span>
                {!m && r?.today && <small className="cp-later">今天算過了，明天再來</small>}
              </div>
            )
          })}
        </div>
        <button className="btn big" onClick={onBack}>回訓練營</button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ 一隻大字靈
function SpiritPage({ sp, book, onBack, onTrain }: { sp: Spirit; book: CampBook; onBack: () => void; onTrain: () => void }) {
  const [wear, setWear] = useState<Wear>(() => loadWear(sp.id))
  const p = spiritProgress(sp, book)
  const on = wearOf(sp, book, wear)
  const sealed = sp.words.filter((w) => book.get(w.id)?.weak.length)
  const toggle = (slot: Slot, id: number) => {
    const cur = on[slot]?.word.id
    const next = { ...wear, [slot]: cur === id ? -1 : id }
    setWear(next); localStorage.setItem(wearKey(sp.id), JSON.stringify(next))
  }
  return (
    <div className="screen kr camp">
      <CampTop title={sp.name} onBack={onBack} back="訓練營" />
      <div className="kr-body">
        <div className="kr-card cp-detail">
          <div className="cp-show"><SpiritBody sp={sp} book={book} size={220} wear={wear} /></div>
          <div className="cp-info">
            <b className="cp-big">{sp.name} · {STAGE_NAME[p.stage]}{p.crown ? ' 👑' : ''}</b>
            <span className="cp-mini wide"><i style={{ width: `${(p.done / p.n) * 100}%` }} /></span>
            <small>收服 {p.done} / {p.n} 個字</small>
            <p className="cp-sub">{p.crown ? '全部收服了，戴上王冠！'
              : p.stage < 4 ? `再練熟 ${p.next} 個字就長大` : `再練熟 ${p.next} 個字就戴上王冠`}</p>
            <div className="cp-stages">
              {[0, 1, 2, 3, 4].map((s) => <img key={s} src={stageImg(sp.id, s)} alt="" className={s <= p.stage ? 'on' : ''} />)}
            </div>
            {sealed.length > 0 && <button className="btn" onClick={onTrain}>救出封印字靈（{sealed.length}）</button>}
          </div>
        </div>
        <h3 className="cp-h">特色字靈（練熟就能幫{sp.name}換造型，點一下戴上或拿下）</h3>
        <div className="cp-items">
          {sp.specials.map((x) => {
            const got = book.isMastered(x.word.id)
            const c = book.get(x.word.id)
            const days = Math.max(...(['recognize', 'listen'] as Skill[]).map((s) => c?.rows[s]?.okDays ?? 0), 0)
            return (
              <button key={x.word.id} disabled={!got} onClick={() => toggle(x.slot, x.word.id)}
                className={'kr-card cp-it' + (got ? ' got' : '') + (book.isGold(x.word.id) ? ' gold' : '') + (on[x.slot]?.word.id === x.word.id ? ' on' : '')}>
                <img src={x.img} alt="" />
                <b>{x.word.word}</b>
                <small>{got ? x.word.zh : `練熟 ${Math.min(days, NEED_DAYS)}/${NEED_DAYS}`}</small>
              </button>
            )
          })}
        </div>
        {sealed.length > 0 && (
          <>
            <h3 className="cp-h">封印中的字靈</h3>
            <div className="cp-sealed">
              {sealed.map((w) => (
                <span key={w.id} className="cp-seal"><img src={stageImg(sp.id, 'x')} alt="" /><b>{w.word}</b></span>
              ))}
            </div>
          </>
        )}
        <h3 className="cp-h">收服的字靈</h3>
        <div className="cp-sealed">
          {sp.words.filter((w) => book.isMastered(w.id)).map((w) => (
            <span key={w.id} className={'cp-seal free' + (book.isGold(w.id) ? ' gold' : '')}><img src={stageImg(sp.id, 'm')} alt="" /><b>{w.word}</b></span>
          ))}
          {!p.done && <p className="cp-wait">還沒有。打塔防或來訓練營，同一個字不同天答對 {NEED_DAYS} 次就收服一隻</p>}
        </div>
      </div>
    </div>
  )
}

export { SPIRIT_OF_THEME }
