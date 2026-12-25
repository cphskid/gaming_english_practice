/**
 * 職業平衡量測。
 *
 * 為什麼需要這支：十四關的血量與出怪間隔是用「每分鐘要答對幾題」回推的
 * （見 data/levels.ts），基準是「一發齊射打一隻」。職業改變那一發的分配，
 * 等於動到那個基準。所以 data/jobs.ts 的倍率不能憑手感訂，要量。
 *
 * 做法：把引擎的戰鬥規則搬成無畫面的模型（移動、出怪、齊射、集火、濺射、
 * 城堡扣血完全照 engine.ts），讓一個「每分鐘答對 N 題、正確率 P」的假想玩家
 * 去跑十四關，兩個職業用同一份蓋塔策略、同一組亂數種子，比較：
 *   1. 每一關要多快才打得過（通關門檻）
 *   2. 打得過的時候城堡還剩幾滴血（餘裕）
 *
 * 目標不是兩欄數字一樣，是兩個職業的**門檻差距夠小**（全關卡平均一題以內），
 * 而且各自要有自己明顯占優的關卡——不然選職業就沒有意義了。
 *
 *   node tools/test/job-balance.mjs          兩個職業跑完十四關
 *   node tools/test/job-balance.mjs --tune   掃描倍率，找門檻最接近的組合
 *   node tools/test/job-balance.mjs --hero   英雄守城讓十四關變簡單多少
 *   node tools/test/job-balance.mjs --pets   寵物上戰場第一批（成年 3 級、最強的情況）讓門檻降多少
 *   加 --no-hero                             把英雄守城關掉再量
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = new URL('../../', import.meta.url).pathname

// --- 把 TS 的資料檔搬進 node（只是為了讀數值，不想為此加一套建置流程）------
function loadData() {
  const dir = mkdtempSync(join(tmpdir(), 'jobbal-'))
  const entry = join(dir, 'entry.ts')
  writeFileSync(entry, `
    export { LEVELS } from '@/data/levels'
    export { JOB_EFFECT } from '@/data/jobs'
    export { TOWERS, CRYSTAL, FOCUS_STEP, FOCUS_MAX, SOLDIER_SLOW, HERO } from '@/data/towers'
    export { PETS } from '@/data/pets'
  `)
  const out = join(dir, 'data.mjs')
  execFileSync(join(ROOT, 'node_modules/.bin/esbuild'), [
    entry, '--bundle', '--format=esm', '--platform=node',
    `--alias:@=${join(ROOT, 'src')}`, `--outfile=${out}`,
  ], { stdio: ['ignore', 'ignore', 'inherit'] })
  return import(out)
}

const { LEVELS, JOB_EFFECT, TOWERS, CRYSTAL, FOCUS_STEP, FOCUS_MAX, HERO, PETS } = await loadData()
/** 帶哪一隻寵物（--pets 用）。null＝不帶。一律算成年 3 級＝最強的情況 */
let petOn = null
const PET_LV = 3
const pv = (a) => (a ? a[PET_LV - 1] : 0)

/** 英雄守城要不要算進去。遊戲裡一直都在，關掉只是為了看它讓難度差多少。 */
let heroOn = !process.argv.includes('--no-hero')
if (process.env.HERO_REACH) HERO.reach = Number(process.env.HERO_REACH)

// --- 引擎裡的常數（engine.ts 頂端）-----------------------------------------
const ENTER_X = 40
const LINE_SPACING = 95
const SOLO_GRACE = 0.4
const ANSWER_COOLDOWN = 0.3
const DT = 1 / 30

// --- 路徑 -------------------------------------------------------------------
function pathLength(pts) {
  let n = 0
  for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return n
}
function pointAt(pts, dist) {
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    if (dist <= seg) {
      const t = seg ? dist / seg : 0
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t }
    }
    dist -= seg
  }
  return pts[pts.length - 1]
}

/** 亂數要可重現，不然兩個職業比的是運氣 */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 蓋塔策略：照「這個塔位沿路罩得到幾個取樣點」排序，由多到少蓋箭塔。
 * 兩個職業共用同一份排序與同一筆預算，職業才是唯一的變因。
 */
function rankSlots(layout) {
  const pts = []
  for (const p of layout.paths) {
    const len = pathLength(p)
    for (let d = 0; d < len; d += 20) {
      const q = pointAt(p, d)
      if (q.x >= 0) pts.push(q)
    }
  }
  return layout.slots
    .map((s, i) => ({
      i,
      cover: pts.reduce((n, q) => n + (Math.hypot(s.x - q.x, s.y - 20 - (q.y - 22)) <= TOWERS.archery.range ? 1 : 0), 0),
    }))
    .sort((a, b) => b.cover - a.cover)
    .map((x) => x.i)
}

/**
 * 跑一關。rate＝每分鐘答題數，acc＝正確率。
 * 回傳 { win, hp, waves, asked, correct }。
 */
function simulate(level, jobKey, { rate, acc, seed }) {
  const rand = rng(seed)
  const job = JOB_EFFECT[jobKey]
  const layout = level.layout
  const rules = level.rules
  const paths = layout.paths
  const pathLen = paths.map(pathLength)
  const order = rankSlots(layout)

  let hp = rules.castleHp
  let crystals = rules.startCoins
  let wave = 1
  let phase = 'build'
  const towers = []
  let enemies = []
  let queue = []
  let spawnGap = 0, spawnTimer = 0
  let target = null, idle = 0, cooldown = 0, answerTimer = 0
  let asked = 0, correct = 0
  const period = 60 / rate
  let t = 0

  // 寵物（engine.ts 的寵物區塊）：塔蓋完、水晶夠就派出，擺在罩到最多路的點
  const pet = petOn ? { spec: PETS[petOn], placed: false, x: 0, y: 0, path: 0, dist: 0, hp: 0, respawn: 0, home: 0, saves: 0, pickFrac: 0 } : null
  const placePet = () => {
    if (!pet || pet.placed || crystals < pet.spec.cost) return
    const sp = pet.spec
    if (sp.home === 'castle') {
      pet.saves = pv(sp.saves)
    } else if (sp.role === 'guard') {
      // 熊、鹿、狗：擺在第一座塔打得到的路段最前面（大家會這樣擺）
      const tw = layout.slots[towers[0]?.slot ?? order[0]]
      let best = null
      paths.forEach((pts, pi) => {
        for (let d = 0; d < pathLen[pi]; d += 6) {
          const q = pointAt(pts, d)
          if (q.x < ENTER_X + 30) continue
          if (Math.hypot(tw.x - q.x, tw.y - 20 - (q.y - 22)) <= TOWERS.archery.range && (!best || d < best.dist)) best = { path: pi, dist: d, x: q.x, y: q.y }
        }
      })
      if (!best) return
      Object.assign(pet, best, { hp: pv(sp.hp), home: best.dist })
    } else if (sp.range) {
      const r = pv(sp.range)
      const pts = paths.flatMap((p, pi) => Array.from({ length: Math.ceil(pathLen[pi] / 20) }, (_, k) => pointAt(p, k * 20)))
      let best = null
      for (let x = 40; x < 960; x += 20) for (let y = 80; y < 560; y += 20) {
        if (pts.some((q) => Math.hypot(q.x - x, q.y - y) < 34)) continue
        if (layout.slots.some((q) => Math.hypot(q.x - x, q.y - 16 - y) < 40)) continue
        const c = pts.reduce((n, q) => n + (Math.hypot(x - q.x, y - 30 - (q.y - 22)) <= r ? 1 : 0), 0)
        if (!best || c > best.c) best = { c, x, y }
      }
      if (!best) return
      pet.x = best.x; pet.y = best.y
    }
    crystals -= sp.cost
    pet.placed = true
  }
  const build = () => {
    // 有錢就蓋，照涵蓋度排序。軍營先不蓋——兩個職業都不蓋才公平，
    // 而且軍營影響的是時間不是傷害分配，放進來只會蓋掉職業的差別。
    for (const slot of order) {
      if (towers.some((x) => x.slot === slot)) continue
      if (crystals < TOWERS.archery.cost) break
      crystals -= TOWERS.archery.cost
      towers.push({ slot })
    }
    // 先把塔蓋滿，剩下的水晶才派寵物（孩子大多這樣；先派寵物會拖到第二座塔，反而更難）
    placePet()
  }

  const spawnNext = (headStart = 0) => {
    const s = queue.shift()
    if (!s) return
    const p = pointAt(paths[s.path], headStart)
    enemies.push({ ...s, dist: headStart, maxHp: s.hp, x: p.x, y: p.y, entered: false })
  }

  const startWave = () => {
    const spec = rules.waves[Math.min(wave - 1, rules.waves.length - 1)]
    queue = []
    for (let i = 0; i < spec.count; i++)
      queue.push({ hp: spec.hp, speed: spec.speed, path: i % paths.length, boss: false })
    if (rules.boss && wave === rules.waves.length)
      queue.push({ hp: rules.boss.hp, speed: rules.boss.speed, path: 0, boss: true })
    spawnGap = spec.gap
    spawnTimer = 0
    phase = 'battle'
    const lead = new Map()
    for (let i = 0; i < 3; i++) {
      const path = queue[0]?.path ?? 0
      const n = lead.get(path) ?? 0
      lead.set(path, n + 1)
      spawnNext(Math.max(0, (2 - n) * LINE_SPACING))
    }
  }

  /** engine.ts 的 volley()，一行一行對過 */
  // 英雄守城門：engine.ts 的 GATE／heroReaches／towerCovers
  const gx = paths.reduce((n, p) => n + p[p.length - 1].x, 0) / paths.length
  const gy = paths.reduce((n, p) => n + p[p.length - 1].y, 0) / paths.length - 22
  const heroReaches = (e) => Math.hypot(gx - e.x, gy - (e.y - 22)) <= HERO.reach
  const towerCovers = (e) => towers.some((tw) => {
    const s = layout.slots[tw.slot]
    return Math.hypot(s.x - e.x, s.y - 20 - (e.y - 22)) <= TOWERS.archery.range
  })
  const petAfter = (e, petIn) => {
    if (!pet?.placed) return
    const sp = pet.spec
    if (sp.role === 'control' && petIn) {
      if (sp.ability === 'slip') { e.chill = pv(sp.secs); e.chillF = pv(sp.chillF) }
      if (sp.ability === 'lost') e.lost = pv(sp.secs)
      if (sp.ability === 'pounce') e.stun = pv(sp.secs)
    }
    if (sp.ability === 'push' && pet.hp > 0) {
      const o = enemies.find((x) => x.path === pet.path && pet.dist - x.dist >= -4 && pet.dist - x.dist < 60)
      if (o) o.dist = Math.max(0, o.dist - pv(sp.push))
    }
    if (sp.ability === 'pick') { pet.pickFrac += pv(sp.pick); const n = Math.floor(pet.pickFrac); pet.pickFrac -= n; crystals += n }
  }
  const volley = (e) => {
    let base = 0, hits = 0
    for (const tw of towers) {
      const s = layout.slots[tw.slot]
      if (Math.hypot(s.x - e.x, s.y - 20 - (e.y - 22)) > TOWERS.archery.range) continue
      hits++; base += TOWERS.archery.damage
    }
    let petDmg = 0
    const petIn = pet?.placed && pet.spec.range && Math.hypot(pet.x - e.x, pet.y - 30 - (e.y - 22)) <= pv(pet.spec.range)
    if (petIn && (pet.spec.role === 'air' || pet.spec.role === 'fire')) {
      petDmg = pv(pet.spec.damage) * (pet.spec.bossMul && e.boss ? pet.spec.bossMul : 1); base += petDmg
    }
    // 英雄守城：engine.ts 的 heroReaches()，只補箭塔罩不到的空隙
    if (heroOn && !hits && !petDmg && heroReaches(e)) { hits++; base += HERO.damage }
    // 控場、梅花鹿、黃金鼠：跟塔打不打得到無關，答對就發動（engine.ts 的 petAfterCorrect）
    petAfter(e, petIn)
    if (!hits && !petDmg) return
    const mult = 1 + FOCUS_STEP * Math.min(FOCUS_MAX, Math.max(0, hits - 1))
    const total = Math.round(base * mult)
    const dead = []
    e.hp -= Math.max(1, Math.round(total * job.focus * (e.boss ? job.bossBonus : 1)))
    if (e.hp <= 0) dead.push(e)
    if (petDmg && pet.spec.ability === 'throw') {
      const dmg = Math.max(1, Math.round(total * (pet.spec.splashShare ?? 0.5)))
      const near = enemies.filter((o) => o !== e && o.entered && !dead.includes(o) && Math.hypot(o.x - e.x, o.y - e.y) <= (pet.spec.splash ?? 60))
        .sort((a, b) => Math.hypot(a.x - e.x, a.y - e.y) - Math.hypot(b.x - e.x, b.y - e.y)).slice(0, pet.spec.splashMax ?? 2)
      for (const o of near) { o.hp -= dmg; if (o.hp <= 0) dead.push(o) }
    }
    if (petDmg && pet.spec.ability === 'breath') {
      const dmg = Math.max(1, Math.round(total * (pet.spec.lineShare ?? 0.5)))
      for (const o of enemies) {
        if (o === e || !o.entered || dead.includes(o) || o.path !== e.path || Math.abs(o.dist - e.dist) > (pet.spec.line ?? 90)) continue
        o.hp -= dmg
        if (o.hp <= 0) dead.push(o)
      }
    }
    if (job.splash > 0 && job.splashShare > 0) {
      const near = enemies
        .filter((o) => o !== e && o.entered)
        .map((o) => ({ o, d: Math.hypot(o.x - e.x, o.y - e.y) }))
        .filter((x) => x.d <= job.splash)
        .sort((a, b) => a.d - b.d)
        .slice(0, job.splashMax)
      const dmg = Math.max(1, Math.round(total * job.splashShare))
      for (const { o } of near) {
        o.hp -= dmg
        if (o.hp <= 0) dead.push(o)
      }
    }
    for (const d of dead) {
      crystals += d.boss ? CRYSTAL.perKill * 5 : CRYSTAL.perKill
      const i = enemies.indexOf(d)
      if (i >= 0) enemies.splice(i, 1)
      if (target === d) target = null
    }
  }

  build()
  startWave()

  // 上限：十四關最長的一關也跑不到 20 分鐘，跑到這裡代表模型壞了
  while (t < 20 * 60) {
    t += DT
    if (cooldown > 0) cooldown -= DT

    if (queue.length) {
      spawnTimer -= DT
      if (spawnTimer <= 0) {
        spawnNext()
        spawnTimer = enemies.length < 2 ? Math.min(spawnGap, 0.8) : spawnGap
      }
    }

    const guard = pet?.placed && pet.spec.role === 'guard' ? pet : null
    if (guard && guard.hp <= 0 && (guard.respawn += DT) > (guard.spec.respawn ?? 6)) { guard.hp = pv(guard.spec.hp); guard.respawn = 0 }
    // 小狗：跑去擋自己那條路最前面那隻
    if (guard && guard.hp > 0 && guard.spec.ability === 'chase') {
      const front = enemies.filter((e) => e.path === guard.path && e.entered).sort((a, b) => b.dist - a.dist)[0]
      const holding = enemies.some((e) => e.path === guard.path && guard.dist - e.dist >= -4 && guard.dist - e.dist < TOWERS.barracks.blockRadius)
      const want = Math.min(pathLen[guard.path] - 50, Math.max(guard.home * 0 + 40, front ? front.dist + 20 : guard.home))
      if (!holding && Math.abs(want - guard.dist) > 2) guard.dist += Math.sign(want - guard.dist) * Math.min(pv(guard.spec.run) * DT, Math.abs(want - guard.dist))
    }
    for (const e of [...enemies]) {
      let held = 1
      if (guard && guard.hp > 0 && guard.path === e.path) {
        const gap = guard.dist - e.dist
        if (gap >= -4 && gap < TOWERS.barracks.blockRadius) { held = pv(guard.spec.slow); guard.hp -= DT * 9 }
      }
      const chill = e.chill > 0 ? e.chillF : 1
      if (e.chill > 0) e.chill -= DT
      if (e.stun > 0) e.stun -= DT
      if (e.lost > 0) { e.lost -= DT; e.dist = Math.max(0, e.dist - e.speed * 0.7 * DT) }
      else if (!(e.stun > 0)) e.dist += e.speed * held * chill * DT
      const p = pointAt(paths[e.path], e.dist)
      e.x = p.x; e.y = p.y
      if (!e.entered && e.x > ENTER_X) e.entered = true
      if (e.dist >= pathLen[e.path] && pet?.placed && pet.saves > 0) {
        pet.saves--
        const i = enemies.indexOf(e)
        if (i >= 0) enemies.splice(i, 1)
        if (target === e) target = null
        continue
      }
      if (e.dist >= pathLen[e.path]) {
        hp -= e.boss ? 3 : 1
        const i = enemies.indexOf(e)
        if (i >= 0) enemies.splice(i, 1)
        if (target === e) target = null
      }
    }

    // 出題：場上少於兩隻要等一下，等太久就照出（engine.ts 的 pickQuestion）
    if (!target) {
      idle += DT
      const ready = enemies.filter((e) => e.entered)
      if (ready.length && (ready.length >= 2 || idle >= SOLO_GRACE)) {
        // 快進城、箭塔打不到的先問（engine.ts 的 pickQuestion）
        const danger = heroOn ? ready.filter((e) => heroReaches(e) && !towerCovers(e)) : []
        target = danger.length
          ? danger.reduce((a, b) => (Math.hypot(gx - a.x, gy - a.y) <= Math.hypot(gx - b.x, gy - b.y) ? a : b))
          : ready[(rand() * ready.length) | 0]
        idle = 0
        asked++
      }
    }

    // 作答
    answerTimer += DT
    if (target && cooldown <= 0 && answerTimer >= period) {
      answerTimer = 0
      cooldown = ANSWER_COOLDOWN
      if (rand() < acc) { correct++; crystals += CRYSTAL.perCorrect; volley(target) }
      target = null
    }

    if (hp <= 0) return { win: false, hp: 0, waves: wave, asked, correct }
    if (!queue.length && !enemies.length) {
      if (wave >= rules.waves.length) return { win: true, hp, waves: wave, asked, correct }
      wave++
      crystals += CRYSTAL.perWave
      if (pet?.placed && pet.spec.ability === 'dig') crystals += pv(pet.spec.dig)
      target = null
      build()
      startWave()
    }
  }
  return { win: false, hp, waves: wave, asked, correct, stalled: true }
}

/** 這一關要每分鐘答對幾題才過得去（十次有八次過就算過）。 */
function threshold(level, job, acc = 0.85) {
  for (let rate = 8; rate <= 80; rate++) {
    let wins = 0
    for (let s = 0; s < 10; s++) if (simulate(level, job, { rate, acc, seed: 1000 + s * 7 }).win) wins++
    if (wins >= 8) return rate
  }
  return Infinity
}

/**
 * 基準線：沒有職業的那一發（整發打在被點到的那一隻身上）。
 * 十四關的數值就是照這個算出來的，所以兩個職業都應該貼著它，
 * 不是互相貼著——不然兩個一起變強，十四關就一起變簡單了。
 */
JOB_EFFECT.plain = { focus: 1, splash: 0, splashShare: 0, splashMax: 0, bossBonus: 1 }

function thresholds(job) {
  return LEVELS.map((lv) => threshold(lv, job))
}

function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length }

function report() {
  const base = thresholds('plain')
  const k = thresholds('knight')
  const m = thresholds('mage')
  console.log('每一關要「每分鐘答對幾題」才打得過（正確率 85%，十次過八次）')
  console.log('基準＝沒有職業效果，也就是 data/levels.ts 當初設計的難度\n')
  console.log('關卡                基準    騎士    法師')
  LEVELS.forEach((lv, i) => {
    const name = (`${lv.no}. ${lv.name}${lv.isBoss ? ' 👑' : ''}`).padEnd(18, ' ')
    const f = (x) => (isFinite(x) ? String(x) : '打不過').padStart(8)
    console.log(name + String(base[i]).padStart(4) + f(k[i]) + f(m[i]))
  })
  const dk = k.map((x, i) => x - base[i])
  const dm = m.map((x, i) => x - base[i])
  const fin = (xs) => xs.every(isFinite)
  console.log(`\n騎士與基準的平均差 ${fin(dk) ? mean(dk).toFixed(2) : '∞'} 題／分`)
  console.log(`法師與基準的平均差 ${fin(dm) ? mean(dm).toFixed(2) : '∞'} 題／分`)
  const bossK = LEVELS.map((l, i) => [l, dk[i], dm[i]]).filter(([l]) => l.isBoss)
  console.log('\n魔王關（騎士應該要比法師好打）：')
  for (const [l, a, b] of bossK) console.log(`  ${l.no}. ${l.name}  騎士 ${a >= 0 ? '+' : ''}${a}  法師 ${isFinite(b) ? (b >= 0 ? '+' : '') + b : '打不過'}`)
  const ok = fin(dk) && fin(dm) && Math.abs(mean(dk)) <= 1.5 && Math.abs(mean(dm)) <= 1.5
  console.log(ok ? '\n✅ 兩個職業都貼著基準，十四關的難度沒被職業改掉' : '\n❌ 偏離基準太多，回去調 data/jobs.ts')
  return ok
}

/** 掃描倍率組合，找兩個職業都貼著基準的那一組。調數值的時候用。 */
function tune() {
  const base = thresholds('plain')
  const score = (job) => {
    const t = thresholds(job)
    if (!t.every(isFinite)) return null
    return mean(t.map((x, i) => x - base[i]))
  }
  console.log('騎士 focus / 魔王加成：')
  for (const [f, bb] of [[1, 1.3], [1, 1.5], [1, 1.8], [0.98, 1.5], [1.02, 1.5]]) {
    JOB_EFFECT.knight = { focus: f, splash: 0, splashShare: 0, splashMax: 0, bossBonus: bb }
    const s = score('knight')
    console.log(`  ${f}  ${bb}  ${s === null ? '打不過' : (s >= 0 ? '+' : '') + s.toFixed(2)}`)
  }
  console.log('\n法師 focus / 濺射半徑 / 濺射倍率 / 最多幾隻：')
  const rows = []
  for (const f of [0.82, 0.85, 0.88]) {
    for (const r of [130, 140, 160]) {
      for (const sh of [0.25, 0.3]) {
        for (const mx of [3]) {
          JOB_EFFECT.mage = { focus: f, splash: r, splashShare: sh, splashMax: mx, bossBonus: 1 }
          const s = score('mage')
          if (s !== null) rows.push({ f, r, sh, mx, s })
        }
      }
    }
  }
  rows.sort((a, b) => Math.abs(a.s) - Math.abs(b.s))
  for (const x of rows.slice(0, 15))
    console.log(`  ${x.f}  ${String(x.r).padStart(4)}  ${x.sh}  ${x.mx}   ${(x.s >= 0 ? '+' : '') + x.s.toFixed(2)}`)
}

/** 英雄守城讓十四關變簡單多少：同一個基準（沒職業），有英雄 vs 沒英雄 */
function heroReport() {
  heroOn = false
  const off = thresholds('plain')
  heroOn = true
  const on = thresholds('plain')
  console.log(`英雄守城（範圍 ${HERO.reach}、傷害 ${HERO.damage}）對通關門檻的影響，單位：每分鐘答對幾題\n`)
  console.log('關卡                沒英雄  有英雄')
  LEVELS.forEach((lv, i) => {
    const name = (`${lv.no}. ${lv.name}${lv.isBoss ? ' 👑' : ''}`).padEnd(18, ' ')
    console.log(name + String(off[i]).padStart(6) + String(on[i]).padStart(8))
  })
  const d = on.map((x, i) => x - off[i])
  console.log(`\n平均差 ${mean(d).toFixed(2)} 題／分，最多 ${Math.min(...d)}`)
}

/** 寵物上戰場：每一隻（3 級）讓每關門檻降多少。目標：平均降 0～0.5、單關最多 1～2 */
function petReport() {
  petOn = null
  const base = thresholds('plain')
  const kinds = Object.keys(PETS).filter((k) => PETS[k].role !== 'learn' && PETS[k].ability !== 'heal' && (!process.env.PET_KINDS || process.env.PET_KINDS.split(',').includes(k)))
  const rows = {}
  for (const k of kinds) { petOn = k; rows[k] = thresholds('plain') }
  petOn = null
  console.log('寵物上戰場（成年 3 級）對通關門檻的影響，單位：每分鐘答對幾題；學習型（祝福）不改戰鬥數值，不列\n')
  console.log('關卡                沒寵物' + kinds.map((k) => PETS[k].skill.padStart(7, '　')).join(''))
  LEVELS.forEach((lv, i) => {
    const name = (`${lv.no}. ${lv.name}${lv.isBoss ? ' 👑' : ''}`).padEnd(18, ' ')
    console.log(name + String(base[i]).padStart(6) + kinds.map((k) => String(rows[k][i] - base[i]).padStart(8)).join(''))
  })
  for (const k of kinds) {
    const d = rows[k].map((x, i) => x - base[i]).slice(1)
    console.log(`${k.padEnd(9)} 平均 ${mean(d).toFixed(2)}  最多 ${Math.min(...d)}`)
  }
}

if (process.argv.includes('--pets')) petReport()
else if (process.argv.includes('--hero')) heroReport()
else if (process.argv.includes('--tune')) tune()
else process.exit(report() ? 0 : 1)
