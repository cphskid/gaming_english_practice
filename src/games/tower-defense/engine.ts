import {
  CRYSTAL, FOCUS_MAX, FOCUS_STEP, HERO, SOLDIER_REACH, TOWERS, UPGRADE, refundOf, spentOn, towersAt, upgradeCost,
} from '@/data/towers'
import { JOB_EFFECT } from '@/data/jobs'
import { BOSS_SKILL, ENEMIES, SHAMAN, SLIME_CHILD_HP, SLIME_CHILD_SPEED, type EnemyKind } from '@/data/enemies'
import { stageOf } from '@/data/levels'
import RAID_ART from '@/data/raid-art-park.json'
import { SPEAKERS, facePath, storyAfter, storyBefore, type Line } from '@/data/story'
import type { GameContext, GameHandle, LevelData, Point, Skill, Word } from '@/core/types'
import { ART, TERRAIN_KEYS, loadArt, onArt } from './art'
import { PLATE_RULES, layoutPlates as runPlateLayout, plateY } from './plates'
import { iconImg, iconUrl } from '@/data/icons'
import { legionById } from '@/data/legions'
import { createHero } from '../hero'
import { towerKey, unitAnchor, unitKey } from '../legion-art'
import { fx } from '@/core/fx'
import { BUFF_NAME, LUMI, PETS, ROLE_DESC, ROLE_NAME, ROLE_ORDER, SNACK, type PetSpec } from '@/data/pets'
import { DECOR, PARK_FALLBACK, mapFlipped, mapUrl, PARK_TERRAIN_KEYS, SPRITES, buildParkTerrain, drawFrame } from './park'

const W = 1088
const H = 576
const TILE = 64
const COLS = 17
const PLATE_FONT = 'bold 17px system-ui, "Segoe UI", sans-serif'
const PLATE_H = PLATE_RULES.height
const PRESS = 0.22

/** 怪要完全走進畫面才算數。這一條是第一次試玩那個「狂點就得分」漏洞的修法。 */
const ENTER_X = 40
/** 答完一題到下一題之間的冷卻，避免連點穿題 */
const ANSWER_COOLDOWN = 0.3
/**
 * 場上只剩一隻可點的怪時，等這麼久還是要出題。
 * 不等的話那隻怪永遠沒有人打得到，會直接走到城堡。
 * 真正的解法是下面那條「少於兩隻就提前放下一隻」，這裡只是整波最後一隻的保險，
 * 所以時間要短，不然玩家會眼睜睜看著怪走卻不能打。
 */
const SOLO_GRACE = 0.4
/** 開場那一小隊怪彼此隔多遠，免得疊在同一格 */
const LINE_SPACING = 95
/**
 * 寒霜陷阱持續幾秒。
 *
 * 本來寫的是「這一波」，但「這一波」沒有長度可以顯示，玩家看不出來它還在不在，
 * 用起來就像沒發生。改成固定秒數，狀態列才有倒數可以看，也才變成一個
 * 要抓時機的判斷（等怪擠成一團再按）。
 */
const SLOW_SECONDS = 15

interface Enemy {
  word: Word
  path: number
  dist: number
  hp: number
  maxHp: number
  speed: number
  art: string
  scale: number
  boss: boolean
  frame: number
  blocked: boolean
  px: number
  /** 牌子這一格該去的位置。px 是慢慢追過去的，不是直接跳過去——見 layoutPlates */
  ptx: number
  /** 牌子離本體多遠、畫在本體下面多深（都是慢慢追的），見 plates.ts */
  ox: number
  ty: number
  pw: number
  tier: number
  /** 進場後第一次排版：牌子要直接出現在本體上，不能從畫面左邊滑進來 */
  laid: boolean
  /** 低的那一層已經空了幾格，見 plates.ts */
  hold: number
  press: number
  good: number
  bad: number
  shake: number
  x: number
  y: number
  /** 完全進場才可以被點、被出題 */
  entered: boolean
  /** 哪一種怪（data/enemies.ts），空字串＝一般哥布林 */
  kind: EnemyKind
  /** 盾還在：盾牌兵一出生就有，魔王的冰盾是血掉一半才張開 */
  shield: boolean
  shieldUsed: boolean
  /** 冰霜塔：還要凍幾秒、凍的時候剩幾成速度 */
  chill: number
  chillF: number
  /** 計時器：巫師補血、魔王召喚（tick）與衝刺（tick2）；charging＝還要衝幾秒 */
  tick: number
  tick2: number
  charging: number
  /** 史萊姆分裂出來的小隻，不會再分 */
  child: boolean
  /** 小獨角獸的彩虹祝福：這一題這隻是錯的、變暗點不下去 */
  dim?: boolean
  /** 寵物控場：小貓撲住（定住幾秒）、枯葉蝶迷路（往回走幾秒） */
  stun?: number
  lost?: number
  /** 打擊感（2026-12-17）：被打中閃白還剩幾秒；被打退（只動畫面，不改路上位置）還剩幾秒、往哪退 */
  hitF?: number
  kb?: number
  kbx?: number
  kby?: number
}

interface Soldier { x: number; y: number; path: number; dist: number; hp: number; maxHp: number; lv: number; respawn: number; slow?: number }
interface Tower { slot: number; kind: string; soldier: Soldier | null; builtAtWave: number; level: number }
interface Pop {
  x: number; y: number; text: string; color: string; life: number
  /** 字前面要不要擺一張圖示（data/icons.ts 的鍵）。沒載好就只寫字。 */
  icon?: string
}
/** 播一次就結束的圖片特效（例如治療）。t 從 0 走到 dur。 */
interface Fx { kind: string; x: number; y: number; t: number; dur: number; size: number }

/**
 * 身上正在生效的狀態。
 *
 * 本來寒霜陷阱的效果是「這一波」，結果是玩家完全看不出來它還在不在——
 * 「這一波」沒有長度可以顯示。改成固定秒數之後才有倒數可以看，
 * 而且變成一個要抓時機的判斷（等怪擠成一團再按），比開場就按掉有趣。
 */
interface Buff { id: string; icon: string; name: string; left: number; dur: number }

/** 擴散出去的圈圈。dur 是它本來有多長命，畫的時候要靠它算擴散到哪了。 */
interface Ring { x: number; y: number; r: number; max: number; life: number; dur: number; color: string }
interface Shot { x0: number; y0: number; x1: number; y1: number; life: number; color?: string }
interface Spawn { hp: number; speed: number; art: string; path: number; boss: boolean; scale: number; kind: EnemyKind }

/** 各種塔射出去那條線的顏色 */
const SHOT_COLOR: Record<string, string> = { frost: '159,216,255', mage: '214,160,255', cannon: '255,170,90' }
/**
 * 新塔、新怪的暫代換色（美術暫停中，見 data/enemies.ts）。
 * 塔拿箭塔的圖、怪拿哥布林的圖，蓋一層顏色上去。
 */
const TOWER_TINT: Record<string, string> = { frost: '#6cc4ff', mage: '#a865e0', cannon: '#4a4a52' }

function pathLength(pts: Point[]): number {
  let L = 0
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return L
}

function pointAt(pts: Point[], dist: number): Point {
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

const SHELL = `
<div class="td-hud">
  <span class="td-stat td-hp">${iconImg('heart', 15)} 20</span>
  <span class="td-stat td-coin">${iconImg('crystal', 15)} 0</span>
  <span class="td-wave">第 1 波</span>
  <div class="td-quiz">
    <span class="td-qemoji">🛡️</span>
    <span class="td-qzh">準備防守</span>
    <span class="td-qhint">蓋好塔再開戰</span>
  </div>
  <span class="td-buffs"></span>
  <button class="td-say" disabled aria-label="再念一次">🔊</button>
  <button class="td-speed" aria-label="切換遊戲速度">🐇 正常</button>
</div>
<div class="td-stage">
  <canvas class="td-cv" width="1088" height="576"></canvas>
  <div class="td-toast"></div>
  <div class="td-ring" hidden></div>
  <div class="td-calls"></div>
  <div class="td-guide" hidden></div>
  <div class="td-story" hidden></div>
  <div class="td-pet" hidden></div>
  <div class="td-petpick" hidden></div>
  <button class="td-lore" hidden aria-label="再看一次這一關的故事">📜</button>
  <div class="td-tray">
    <button class="td-card td-sel" data-kind="archery"><b>${iconImg('bow', 15)} 箭塔 <i>40</i></b><span>射程內的怪會被它射中</span></button>
    <button class="td-card" data-kind="barracks"><b>${iconImg('shield', 15)} 軍營 <i>30</i></b><span>派士兵擋路，替你爭取時間</span></button>
    <button class="td-btn td-sell" hidden>拆除</button>
    <button class="td-btn td-go">開始第 1 波</button>
  </div>
</div>`

/** 守塔裡會跟著軍團換的圖 */
const LEGION_KEYS = ['warrior', 'archery']

export function mountTowerDefense(root: HTMLElement, ctx: GameContext): GameHandle {
  const level = ctx.level as LevelData
  const { layout, rules } = level
  const PATHS = layout.paths
  const PATH_LEN = PATHS.map(pathLength)
  const SLOTS = layout.slots

  root.innerHTML = SHELL
  const $ = <T extends Element>(s: string) => root.querySelector(s) as T
  const cv = $<HTMLCanvasElement>('.td-cv')
  const c2d = cv.getContext('2d')!
  const elHp = $<HTMLElement>('.td-hp')
  const elCoin = $<HTMLElement>('.td-coin')
  const elWave = $<HTMLElement>('.td-wave')
  const elEmoji = $<HTMLElement>('.td-qemoji')
  const elZh = $<HTMLElement>('.td-qzh')
  const elHint = $<HTMLElement>('.td-qhint')
  const elSay = $<HTMLButtonElement>('.td-say')
  const elTray = $<HTMLElement>('.td-tray')
  const elGo = $<HTMLButtonElement>('.td-go')
  const elSell = $<HTMLButtonElement>('.td-sell')
  const elToast = $<HTMLElement>('.td-toast')
  const elBuffs = $<HTMLElement>('.td-buffs')
  const elRing = $<HTMLElement>('.td-ring')
  const elCalls = $<HTMLElement>('.td-calls')
  const elGuide = $<HTMLElement>('.td-guide')
  const elStory = $<HTMLElement>('.td-story')
  const elLore = $<HTMLButtonElement>('.td-lore')
  const elSpeed = $<HTMLButtonElement>('.td-speed')
  // 🐢 慢速（2026-11-30 問題回報 #100/#101：孩子想自己調速度）：整場時間變 0.7 倍，
  // 怪、塔、出怪間隔一起變慢，難度比例不變，只是多一點時間看題、蓋塔。記在這台裝置。
  const SLOW_KEY = 'td-slow'
  let slow = false
  try { slow = localStorage.getItem(SLOW_KEY) === '1' } catch { /* 讀不到就正常速 */ }
  const syncSpeed = () => {
    elSpeed.textContent = slow ? '🐢 慢速' : '🐇 正常'
    elSpeed.classList.toggle('on', slow)
  }
  syncSpeed()
  elSpeed.addEventListener('click', (ev) => {
    ev.stopPropagation()
    slow = !slow
    try { localStorage.setItem(SLOW_KEY, slow ? '1' : '0') } catch { /* 存不了就這一場 */ }
    ctx.audio.unlock(); ctx.audio.play('ui-tap')
    syncSpeed()
  })
  elSpeed.addEventListener('pointerdown', (ev) => ev.stopPropagation())
  /** 這一關蓋得到的塔（新塔照關卡解鎖，見 data/towers.ts） */
  const BUILDABLE = rules.side?.towers ?? towersAt(level.no)
  /** 聽音幽靈要念字給你聽；這台裝置念不出來就退回看中文 */
  const CAN_SPEAK = 'speechSynthesis' in window

  // 素材是一張一張進來的，ART 這個物件會就地長大，所以拿參考就好，不用重新指派。
  const img = ART
  /**
   * 身上那一套軍團。**守塔只換軍營士兵和箭塔**（Chuck 2026-09-24 定案），
   * 地圖、城堡、軍營都不動——豬軍團的地形是側視的，做不出守塔的俯視彎路。
   */
  const legion = legionById(ctx.legion)
  /**
   * 樂園畫風（2026-10-10 改版，見 park.ts）。規則完全不動，只換畫面和蓋塔、開波的操作方式。
   * 2026-10-11 起三章都套：第二章雪地、第三章草原，底圖、城堡、兩種怪各有一套（鍵名接 -snow / -meadow）。
   */
  const PARK = true
  const PSUF = level.skin.tileset === 'snow' || level.skin.tileset === 'meadow' ? '-' + level.skin.tileset : ''
  /** 這一章的新畫風圖：有 -snow / -meadow 版就用，沒有退回第一章那張 */
  const pimg = (k: string) => (PSUF && img[k + PSUF]) || img[k]
  if (PARK) root.classList.add('td-park')
  let terrain: HTMLCanvasElement | null = null
  /**
   * 整張畫好的關卡底圖（2026-10-10 Chuck：路要跟選關大地圖同一種畫風，別太幼）。
   * 一個版面一張（public/td-park/maps/<版面>.webp）；上下翻的版面（名字結尾 M）第二、三章用重畫的 <版面>M-snow/-meadow.webp，其他才拿同一張翻過來畫。
   * 樹、石頭、路都已經畫在圖上，所以有這張就不畫 decor、也不用程式畫路；圖還沒到之前先用舊的程式地形墊著。
   */
  /**
   * 新畫風這一關要抓哪些圖：p- 開頭的，但「程式畫地圖」用的地面、海、樹石（PARK_FALLBACK）
   * 只有底圖抓不到時才要——有底圖就不跟它搶頻寬。
   */
  let mapFailed = false
  /** 穿別的軍團時，軍營士兵和箭塔換那一套的手繪圖（legion-art.ts） */
  const LG_SOLDIER = legion.id ? unitKey(legion, 'recognize', 'u_spear', 1) : ''
  const LG_TOWER = legion.id ? towerKey(legion, false) : 'p-archery'
  /**
   * 新塔、塔升級、新怪的圖（pv- 開頭，2026-10-24）：只抓這一關用得到的——
   * 蓋得到的塔的各級、這一關會出現的怪（魔王會召喚小狼就加狼）。
   */
  const VARIETY_KEYS = new Set<string>([
    ...towersAt(level.no).flatMap((k) => [1, 2, 3].map((l) => `pv-${k}-${l}`)),
    ...rules.waves.flatMap((w) => (w.kinds ?? []).filter(Boolean).map((k) => 'pv-en-' + k)),
    ...(rules.boss?.skills?.includes('summon') ? ['pv-en-wolf'] : []),
  ])
  /**
   * 章尾魔王長成團戰裡那一隻（2026-11-12 美術解凍）：這一章的 foe 是團戰魔王，就抓團戰的動作條
   * （public/td-park/raid/b-<id>.webp，六格：待機×2、攻擊×2、受傷、倒下）。劇情魔王（哥布林大王、莫爾格…）
   * 和圖還沒到的時候照舊畫大食人魔。
   */
  const FOE = level.isBoss ? stageOf(level.no).foe : ''
  const FOE_SPEC = (RAID_ART as Record<string, { frames: number; anchor: number }>)[FOE]
  /** 團戰魔王比食人魔大一號 */
  const FOE_H = 1.45
  const foeIm = FOE_SPEC ? new Image() : null
  if (foeIm) foeIm.src = `${import.meta.env.BASE_URL}td-park/raid/b-${FOE}.webp`.replace(/([^:])\/{2,}/g, '$1/')
  const foeReady = () => !!foeIm && foeIm.complete && foeIm.naturalWidth > 0
  const parkKeys = (k: string) => k === LG_SOLDIER || k === LG_TOWER || VARIETY_KEYS.has(k) || k.startsWith('p-') && (mapFailed || !MAP_NAME || !PARK_FALLBACK.has(k)) &&
    // 別章的城堡和怪不用抓
    !((k.endsWith('-snow') || k.endsWith('-meadow')) && !k.endsWith(PSUF || '#'))
  const MAP_NAME = PARK && level.skin.map ? level.skin.map : ''
  const MAP_FLIP = mapFlipped(MAP_NAME, level.skin.tileset)
  const mapIm = new Image()
  let mapReady = false
  if (MAP_NAME) {
    mapIm.onload = () => { mapReady = mapIm.naturalWidth > 0; terrain = null }
    // 底圖真的抓不到（斷線、檔案不見）才退回程式畫的地圖
    mapIm.onerror = () => { mapFailed = true; void loadArt(parkKeys) }
    mapIm.src = mapUrl(MAP_NAME, level.skin.tileset)
  }
  /** 開打前一定要到的圖：地圖、城堡、兩種怪 */
  function parkReady() {
    return (mapReady || mapFailed || !MAP_NAME) && !!pimg('p-castle') && !!pimg('p-goblin') && !!pimg('p-ogre')
  }
  function buildMapTerrain(): HTMLCanvasElement {
    const cnv = document.createElement('canvas'); cnv.width = W; cnv.height = H
    const g = cnv.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    if (MAP_FLIP) { g.translate(0, H); g.scale(1, -1) }
    g.drawImage(mapIm, 0, 0, W, H)
    return cnv
  }
  // 地形先畫在暫存畫布上再整張貼；地形用到的圖後到的話得把它作廢重畫。
  const unArt = onArt((k) => {
    if (TERRAIN_KEYS.includes(k) || PARK_TERRAIN_KEYS.includes(k) || k === 'p-flowers' || k === 'p-bush') terrain = null
  })

  // 各章的外觀（2026-09-25）：第二章雪地、第三章乾草原。圖是同一套調色出來的，
  // 鍵名後面接 _snow / _meadow；那一張還沒下載到（或第一章）就用原本的，畫面不會空掉。
  const TILESET = level.skin.tileset === 'snow' || level.skin.tileset === 'meadow' ? level.skin.tileset : ''
  const skinned = (key: string): HTMLImageElement | undefined =>
    (TILESET && img[key + '_' + TILESET]) || img[key]
  // 城堡：第二章是神殿（瘦高），其他章是城堡。照圖本身的比例畫，不壓扁。
  const CASTLE_KEY = TILESET === 'snow' ? 'temple' : 'castle'
  let raf = 0
  let dead = false
  let paused = false

  const S = {
    phase: 'build' as 'build' | 'battle' | 'done',
    wave: 1,
    hp: rules.castleHp,
    crystals: rules.startCoins,
    towers: [] as Tower[],
    enemies: [] as Enemy[],
    shots: [] as Shot[],
    pops: [] as Pop[],
    rings: [] as Ring[],
    target: null as Enemy | null,
    askedAt: 0,
    /** 聽音題自動重念了幾次（同一題最多兩次） */
    replays: 0,
    cooldown: 0,
    idle: 0,
    correct: 0,
    asked: 0,
    combo: 0,
    spawnQueue: [] as Spawn[],
    spawnTimer: 0,
    spawnGap: 3,
    picked: 'archery',
    selected: null as number | null,
    hinted: false,
    buffs: [] as Buff[],
    fx: [] as Fx[],
    t: 0,
  }

  /**
   * 英雄守的是**城門**（每條路的終點取平均），不是他腳下。
   *
   * 0.20.0～0.22.0 是從英雄胸口量：他站在城堡右下角，路卻是從城堡左邊偏上進城，
   * 範圍收到 90 之後第一章十四關只有少數幾條路經過圈內，大部分關卡英雄永遠不出手
   * （回報 #9、#10）。改從城門量，每一條路的最後一段都在圈裡。
   */
  const GATE = (() => {
    const ends = layout.paths.map((p) => p[p.length - 1])
    return { x: ends.reduce((n, q) => n + q.x, 0) / ends.length, y: ends.reduce((n, q) => n + q.y, 0) / ends.length - 22 }
  })()
  /**
   * 你本人（職業英雄），站在城門前（2026-09-26 Chuck：站在城堡前比較有守城的樣子；
   * 原本站在城堡右下角，離怪進城的地方很遠）。箭塔都打不到的怪走進城門 HERO.reach 以內，
   * 答對時由他出一發跟一座箭塔一樣的傷害（在 volley 裡算）；其他時候只演動畫。見 games/hero.ts。
   */
  const HERO_HOME = { x: GATE.x - 44, y: GATE.y + 22 + 26 }
  const hero = PARK
    ? createHero(ctx.job, HERO_HOME.x, HERO_HOME.y, 66, -1, 'park')
    : createHero(ctx.job, HERO_HOME.x, HERO_HOME.y, 58, -1)
  /** 這隻怪在不在英雄守的範圍裡：從城門到怪身體 */
  const heroReaches = (e: Enemy) => Math.hypot(GATE.x - e.x, GATE.y - (e.y - 22)) <= HERO.reach
  /** 塔升級之後的射程與傷害（data/towers.ts 的 UPGRADE） */
  const towerRange = (t: Tower) => TOWERS[t.kind].range + (TOWERS[t.kind].range ? UPGRADE.range[t.level - 1] : 0)
  const towerDamage = (t: Tower) => TOWERS[t.kind].damage * UPGRADE.damage[t.level - 1]
  const inRange = (t: Tower, x: number, y: number) => {
    const s = SLOTS[t.slot]
    return Math.hypot(s.x - x, s.y - 20 - (y - 22)) <= towerRange(t)
  }
  /** 有沒有任何一座會打人的塔打得到牠 */
  const towerCovers = (e: Enemy) => S.towers.some((t) => TOWERS[t.kind].damage > 0 && inRange(t, e.x, e.y))
  /** 這一題是不是用聽的（聽音幽靈） */
  const listening = (e: Enemy | null) => !!e && e.kind === 'ghost' && CAN_SPEAK

  /** 怪現在剩幾成速度。寒霜陷阱生效中就是三成慢。 */
  const slowFactor = () => (S.buffs.some((b) => b.id === 'slow-30') ? 0.7 : 1)

  // ---------------------------------------------------------------- 工具
  function toast(msg: string) {
    elToast.textContent = msg
    elToast.classList.add('on')
    window.clearTimeout((elToast as HTMLElement & { _t?: number })._t)
    ;(elToast as HTMLElement & { _t?: number })._t = window.setTimeout(
      () => elToast.classList.remove('on'), 1600,
    )
  }
  /** 手機震動跟著「畫面特效」開關（src/core/fx.ts）：輕柔就不震 */
  function buzz(ms: number | number[]) { fx.buzz(ms) }

  // ---------------------------------------------------------------- 打擊感（2026-12-17 Chuck 照評估建議）
  // 只給「答對、打中、打倒」：頓一下（頓幀）、怪閃白、往後退一小段、命中火花；
  // 整關最後一擊和打倒魔王再加重：頓久一點、慢動作、畫面震、淡淡閃一下。
  // 答錯不加料（照舊只晃一下＋✗）。上限與「輕柔」模式都在 src/core/fx.ts，跟樂園齒輪同一個開關。
  // 頓幀和慢動作只影響這台的畫面時間；塔防是單人，不牽涉同步。
  interface Spark { x: number; y: number; vx: number; vy: number; life: number; dur: number; color: string; len: number }
  const sparks: Spark[] = []
  let stopT = 0, slowT = 0, camT = 0, camPx = 0, flashA = 0, finaleT = 0
  const meter = fx.meter()
  const KB_DUR = 0.18
  function sparkAt(x: number, y: number, n: number, color: string, spd = 260) {
    n = fx.parts(n)
    for (let i = 0; i < n && sparks.length < 70; i++) {
      const a = Math.random() * Math.PI * 2, v = spd * (0.45 + Math.random() * 0.55)
      const dur = 0.22 + Math.random() * 0.16
      sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40, life: dur, dur, color, len: 10 + Math.random() * 9 })
    }
  }
  function shakeCam(px: number, sec: number) {
    const cw = cv.clientWidth || W
    camPx = Math.max(camPx, (fx.shake(px, cw) * W) / cw)
    camT = Math.max(camT, fx.shakeSec(sec))
  }
  /** 打中一隻：power＝幾座塔一起打（越多越重） */
  function impact(e: Enemy, power: number, color: string, kill: boolean) {
    e.hitF = 0.1
    const ahead = pointAt(PATHS[e.path], e.dist + 6)
    const dx = e.x - ahead.x, dy = e.y - ahead.y, d = Math.hypot(dx, dy) || 1
    const k = Math.min(10, 4 + power * 2)
    e.kb = KB_DUR; e.kbx = (dx / d) * k; e.kby = (dy / d) * k
    sparkAt(e.x, e.y - 26, (kill ? 12 : 6) + power * 2, color)
    stopT = Math.max(stopT, fx.stop(kill ? 0.06 : 0.035 + 0.01 * power))
  }
  /** 打倒魔王／整關最後一擊 */
  function bigFinish(x: number, y: number, last: boolean) {
    stopT = fx.stop(0.08)
    slowT = Math.max(slowT, fx.slow(last ? 0.55 : 0.4))
    shakeCam(6, 0.25)
    flashA = Math.max(flashA, fx.flash(0.25))
    sparkAt(x, y - 30, 22, '255,224,138', 340)
    S.rings.push({ x, y: y - 24, r: 18, max: 110, life: 0.6, dur: 0.6, color: '#ffe08a' })
    buzz([20, 40, 20])
  }
  /** 特效計時都用真實時間走：頓幀時火花和閃白照樣淡掉 */
  function fxStep(real: number) {
    for (let i = sparks.length - 1; i >= 0; i--) {
      const p = sparks[i]
      p.life -= real; p.x += p.vx * real; p.y += p.vy * real; p.vx *= 0.9; p.vy = p.vy * 0.9 + 300 * real
      if (p.life <= 0) sparks.splice(i, 1)
    }
    for (const e of S.enemies) {
      if (e.hitF) e.hitF = Math.max(0, e.hitF - real)
      if (e.kb) e.kb = Math.max(0, e.kb - real)
    }
    if (camT > 0) { camT -= real; if (camT <= 0) camPx = 0 }
    if (flashA > 0) flashA = Math.max(0, flashA - real * 1.6)
    if (finaleT > 0) finaleT -= real
  }
  function drawSparks() {
    if (!sparks.length) return
    c2d.lineCap = 'round'
    for (const p of sparks) {
      const t = p.life / p.dur, v = Math.hypot(p.vx, p.vy) || 1
      c2d.strokeStyle = 'rgba(' + p.color + ',' + Math.min(1, t * 1.6) + ')'
      c2d.lineWidth = 2.5 + 2.5 * t
      c2d.beginPath(); c2d.moveTo(p.x, p.y); c2d.lineTo(p.x - (p.vx / v) * p.len * t, p.y - (p.vy / v) * p.len * t); c2d.stroke()
    }
  }
  /** 閃白用的整張白色剪影（被打到才做，一種怪一張） */
  const whiteCache = new Map<HTMLImageElement | HTMLCanvasElement, HTMLCanvasElement>()
  function whiteOf(im: HTMLImageElement | HTMLCanvasElement): HTMLCanvasElement {
    let c = whiteCache.get(im)
    if (!c) {
      c = document.createElement('canvas')
      c.width = im.width; c.height = im.height
      const g = c.getContext('2d')!
      g.drawImage(im, 0, 0)
      g.globalCompositeOperation = 'source-in'
      g.fillStyle = '#fff'
      g.fillRect(0, 0, c.width, c.height)
      whiteCache.set(im, c)
    }
    return c
  }
  /**
   * 念一個字。2026-12-11 問題回報 #138（Firefox）：答對時念剛點的字、馬上又 cancel 再念下一題，
   * Firefox 會把下一題吞掉，之後還可能整個卡住不念。正在念的話先停掉、隔一下再念，只念最後一個；
   * 卡在暫停狀態就 resume。
   */
  let speakSeq = 0
  function speak(t: string, rate = 0.85) {
    if (!('speechSynthesis' in window)) return
    const my = ++speakSeq
    const go = () => {
      if (my !== speakSeq) return
      try {
        const u = new SpeechSynthesisUtterance(t)
        u.lang = 'en-US'; u.rate = rate
        speechSynthesis.speak(u)
        if (speechSynthesis.paused) speechSynthesis.resume()
      } catch { /* 念不出來就算了 */ }
    }
    try {
      if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); window.setTimeout(go, 150) } else go()
    } catch { /* 念不出來就算了 */ }
  }

  /**
   * 水晶入帳。水晶只活在這一場裡，結束就歸零，跟角色金幣是兩條線。
   * 角色金幣由 core 從答題事件算，遊戲碰不到。
   */
  function gainCrystals(n: number, x: number, y: number) {
    S.crystals += n
    S.pops.push({ x, y, text: '+' + n, icon: 'crystal', color: '#8fd8ff', life: 1 })
    ctx.audio.play('coin')
    syncUI()
  }

  /** 拿一個目前畫面上還沒出現的字，避免兩隻怪同名沒辦法分辨 */
  function freshWord(skill?: Skill): Word | null {
    const onScreen = new Set(S.enemies.map((e) => e.word.id))
    for (let i = 0; i < 8; i++) {
      const q = ctx.nextQuestion(skill)
      if (!q) return null
      if (!onScreen.has(q.word.id)) return q.word
    }
    return ctx.nextQuestion(skill)?.word ?? null
  }

  // ---------------------------------------------------------------- 寵物上戰場（2026-12-24／25，data/pets.ts）
  /**
   * 一場只帶一隻，第一關是新手教學不放寵物。17 隻分六種角色（守衛、空中、火力、控場、後勤、學習），
   * 每隻有自己的出手方式（PetSpec.ability）。站的地方看 home：路上（守衛）、路旁空地、城堡旁（自動站好）。
   * 打怪、控場、撿水晶都只在答對時發動，跟塔一樣；數值跑過平衡測試（job-balance.mjs --pets）。
   * 寵物島吃了點心（還沒過期）＝點心加成，這一場能力 ×SNACK。
   */
  const PET_ON = level.no > 1 || !!rules.side
  const petEl = $<HTMLElement>('.td-pet')
  const petPickEl = $<HTMLElement>('.td-petpick')
  const myPets = (ctx.pets ?? []).filter((p) => PETS[p.species])
  const LUMI_FACE = `${import.meta.env.BASE_URL}td-park/p-face-lumi.webp`.replace(/([^:])\/{2,}/g, '$1/')
  const CASTLE_SPOT = { x: HERO_HOME.x - 64, y: HERO_HOME.y + 8 }
  interface PetNow {
    id: number; species: string; name: string; spec: PetSpec; lv: number
    placed: boolean; x: number; y: number
    act: number; energy: number; bless: number; guard: Soldier | null
    /** 出手動作 */
    anim: PetAnim | null; swipeCd: number
    /** 點心加成：吃了什麼（run/jump/swim/happy），沒有是 null */
    snack: string | null
    /** 鼯鼠這一波還能換幾次位置、綠蠵龜這場還能擋幾隻、小狗原本擺的位置、黃金鼠撿到一半的水晶 */
    glide: number; saves: number; homeDist: number; pickFrac: number
    /** 小狗正在跑（秒，跑的時候換走路圖） */
    moveT: number; face: boolean
  }
  interface PetAnim { kind: 'swoop' | 'breath' | 'swipe' | 'dig' | 'cast' | 'throw'; t: number; dur: number; tx: number; ty: number; hit: boolean; fx?: string }
  /** 寵物自己的特效粒子：火焰、羽毛、泥土、水晶、彩虹、爪痕、果子、水花、枯葉、音符 */
  interface PetFx { kind: 'flame' | 'feather' | 'dirt' | 'gem' | 'rainbow' | 'claw' | 'fruit' | 'drop' | 'leaf' | 'note'; x: number; y: number; vx: number; vy: number; life: number; dur: number; r: number; x1?: number; y1?: number }
  const petFx: PetFx[] = []
  let petTold = false // 開戰時寵物還沒派，只提醒一次
  let ghostTold = 0 // 領角鴞：這一波提醒過聽音幽靈了沒（記波數）
  let owlAt = 0 // 領角鴞：什麼時候慢慢再念一次（performance.now()）
  let pet: PetNow | null = null
  let placing = false
  const petIms = new Map<string, HTMLImageElement>()
  /** 寵物島的圖（樂園網站 img/pet/）。抓不到（本機、沒接樂園）就用露米的臉代替 */
  const petUrl = (species: string, stage: number, pose: string) =>
    species === 'lumi' || !ctx.petArt ? LUMI_FACE : ctx.petArt(species, Math.min(3, Math.max(1, stage)), pose)
  function petIm(pose: string): HTMLImageElement | null {
    if (!pet) return null
    const url = petUrl(pet.species, pet.lv, pose)
    let im = petIms.get(url)
    if (!im) { im = new Image(); im.src = url; petIms.set(url, im) }
    return im.complete && im.naturalWidth > 0 ? im : null
  }
  const snackOf = (o: { buff?: string | null; buffUntil?: string | null }) =>
    o.buff && (!o.buffUntil || Date.parse(o.buffUntil) > Date.now()) ? o.buff : null
  const snackMins = (o: { buffUntil?: string | null }) =>
    o.buffUntil ? Math.max(1, Math.round((Date.parse(o.buffUntil) - Date.now()) / 60000)) : 0
  /** 需要孩子點卡片派出（花水晶擺位置）的寵物；城堡旁、不用水晶的（學習型）開場就站好 */
  const needsDeploy = (sp: PetSpec) => !(sp.home === 'castle' && sp.cost === 0)
  function choosePet(id: number | null) {
    const o = myPets.find((p) => p.id === id)
    const base = { placed: false, x: 0, y: 0, act: 0, energy: 0, bless: 0, guard: null, anim: null, swipeCd: 0, glide: 0, saves: 0, homeDist: 0, pickFrac: 0, moveT: 0, face: false }
    pet = o
      ? { ...base, id: o.id, species: o.species, name: o.name, spec: PETS[o.species], lv: o.stage, snack: snackOf(o) }
      : { ...base, id: 0, species: 'lumi', name: '露米', spec: LUMI, lv: 1, snack: null }
    try { localStorage.setItem('td-pet', String(o?.id ?? 0)) } catch { /* 記不住就算了 */ }
    if (!needsDeploy(pet.spec)) placePetAt(CASTLE_SPOT.x, CASTLE_SPOT.y)
    for (const pose of ['idle', 'cheer', 'jump', 'dig', 'sleep', 'slide', 'angry', 'land', 'perch', 'walk1', 'walk2']) petIm(pose)
    syncPet()
  }
  /**
   * 1～3 級各一個值的那種欄位，照這隻寵物的等級拿；有點心加成再 ×SNACK。
   * low＝越小越強的欄位（剩幾成速度、剩幾成時間），加成時除以 SNACK。
   */
  const lv = (a: number[] | undefined, low = false) => {
    if (!a) return 0
    const v = a[Math.min(a.length, pet?.lv ?? 1) - 1]
    if (!pet?.snack) return v
    if (low) return v / SNACK
    return Number.isInteger(v) && v >= 4 ? Math.round(v * SNACK) : v * SNACK
  }
  const petRange = () => lv(pet?.spec.range)
  const ab = () => pet?.spec.ability
  const inPetRange = (e: Enemy) => !!pet?.placed && Math.hypot(pet.x - e.x, pet.y - 30 - (e.y - 22)) <= petRange()
  function nearestOnPath(x: number, y: number) {
    let best = { d: Infinity, path: 0, dist: 0, x: 0, y: 0 }
    PATHS.forEach((pts, pi) => {
      for (let d = 0; d < PATH_LEN[pi]; d += 6) {
        const p = pointAt(pts, d)
        const k = Math.hypot(p.x - x, p.y - y)
        if (k < best.d) best = { d: k, path: pi, dist: d, x: p.x, y: p.y }
      }
    })
    return best
  }
  function placePetAt(x: number, y: number): boolean {
    if (!pet) return false
    const sp = pet.spec
    let guard: Soldier | null = null
    if (sp.home === 'castle') { x = CASTLE_SPOT.x; y = CASTLE_SPOT.y }
    else if (sp.home === 'path') {
      const n = nearestOnPath(x, y)
      if (n.d > 44 || n.x < ENTER_X + 30) { toast(`${pet.name}要擺在路上`); return false }
      x = n.x; y = n.y
      const hp = Math.round(lv(sp.hp))
      guard = { x, y, path: n.path, dist: n.dist, hp, maxHp: hp, lv: pet.lv, respawn: 0, slow: lv(sp.slow, true) }
      pet.homeDist = n.dist
    } else {
      if (x < 30 || x > W - 30 || y < 60 || y > H - 10) return false
      if (nearestOnPath(x, y).d < 34) { toast(`${pet.name}要擺在路旁邊的空地，不能擋在路上`); return false }
      if (SLOTS.some((q) => Math.hypot(q.x - x, q.y - 16 - y) < 40)) { toast('那裡是塔位，換旁邊的空地'); return false }
    }
    if (!pet.placed) {
      if (S.crystals < sp.cost) { toast('水晶不夠，還差 ' + (sp.cost - S.crystals) + ' 顆'); return false }
      S.crystals -= sp.cost
      pet.saves = Math.round(lv(sp.saves))
    }
    if (S.phase === 'battle' && pet.placed) {
      // 鼯鼠開戰中滑翔換位置：滑過去的那一下用俯衝動作
      pet.glide--
      pet.anim = { kind: 'swoop', t: 0.42 * 0.8, dur: 0.8, tx: pet.x, ty: pet.y - 26, hit: true }
      sparkAt(x, y - 20, 8, '200,220,255', 180)
    }
    pet.guard = guard
    pet.x = x; pet.y = y; pet.placed = true; pet.act = 0.8
    placing = false
    if (needsDeploy(sp)) { ctx.audio.play('tower-build'); S.rings.push({ x, y: y - 10, r: 10, max: 46, life: 0.5, dur: 0.5, color: '#ffe08a' }) }
    syncUI(); syncPet()
    return true
  }
  /** 答對時寵物這一發（空中、火力）：打得到就回傳傷害，打不到回傳 0 */
  function petShot(e: Enemy): number {
    if (!pet?.placed || (pet.spec.role !== 'air' && pet.spec.role !== 'fire')) return 0
    if (!inPetRange(e)) return 0
    const sp = pet.spec
    pet.act = 0.6
    const a = sp.ability
    // 藍鵲、鼯鼠飛過去啄；石虎撲過去咬；小火龍原地噴火；獼猴丟果子（特效在 petStep／drawPetFx）
    pet.anim = a === 'breath' ? { kind: 'breath', t: 0, dur: 0.7, tx: e.x, ty: e.y - 26, hit: false }
      : a === 'throw' ? { kind: 'throw', t: 0, dur: 0.7, tx: e.x, ty: e.y - 26, hit: false }
      : { kind: 'swoop', t: 0, dur: 0.95, tx: e.x, ty: e.y - 26, hit: false, fx: a === 'strike' ? 'claw' : 'feather' }
    if (a === 'throw') petFx.push({ kind: 'fruit', x: pet.x, y: pet.y - 40, x1: e.x, y1: e.y - 26, vx: 0, vy: 0, life: 0.32, dur: 0.32, r: 8 })
    const col = sp.role === 'air' ? '#9fd0ff' : a === 'strike' ? '#ffd27a' : '#ffb27a'
    S.pops.push({ x: e.x - 10, y: e.y - 62, text: sp.skill + '！', color: col, life: 0.9 })
    let dmg = lv(sp.damage)
    if (sp.batMul && e.kind === 'bat') dmg *= sp.batMul
    if (sp.bossMul && e.boss) dmg *= sp.bossMul
    return dmg
  }
  /** 打完之後的連帶傷害：小火龍同一條路一起燒、獼猴的果子濺到旁邊 */
  function petBurn(e: Enemy, total: number, dead: Set<Enemy>) {
    const a = ab()
    if (a === 'breath') {
      const dmg = Math.max(1, Math.round(total * (pet!.spec.lineShare ?? 0.5)))
      let n = 0
      for (const o of S.enemies) {
        if (o === e || !o.entered || dead.has(o) || o.path !== e.path || Math.abs(o.dist - e.dist) > (pet!.spec.line ?? 90)) continue
        o.hp -= dmg; o.shake = 0.25; o.hitF = 0.08; n++
        sparkAt(o.x, o.y - 24, 4, '255,140,60', 200)
        S.pops.push({ x: o.x + 14, y: o.y - 34, text: '-' + dmg, color: '#ffb27a', life: 0.8 })
        if (o.hp <= 0) dead.add(o)
      }
      if (n) S.rings.push({ x: e.x, y: e.y - 20, r: 14, max: pet!.spec.line ?? 90, life: 0.45, dur: 0.45, color: '#ff9a4a' })
    } else if (a === 'throw') {
      const sp = pet!.spec
      const dmg = Math.max(1, Math.round(total * (sp.splashShare ?? 0.5)))
      const near = S.enemies
        .filter((o) => o !== e && o.entered && !dead.has(o) && Math.hypot(o.x - e.x, o.y - e.y) <= (sp.splash ?? 60))
        .sort((p, q) => Math.hypot(p.x - e.x, p.y - e.y) - Math.hypot(q.x - e.x, q.y - e.y))
        .slice(0, sp.splashMax ?? 2)
      for (const o of near) {
        o.hp -= dmg; o.shake = 0.25; o.hitF = 0.08
        sparkAt(o.x, o.y - 24, 5, '255,190,80', 200)
        S.pops.push({ x: o.x + 14, y: o.y - 34, text: '-' + dmg, color: '#ffd08a', life: 0.8 })
        if (o.hp <= 0) dead.add(o)
      }
      S.rings.push({ x: e.x, y: e.y - 20, r: 10, max: sp.splash ?? 60, life: 0.4, dur: 0.4, color: '#ffc46b' })
    }
  }
  /**
   * 答對、齊射之後：控場寵物對打到的那隻出手（滑倒、迷路、定住），梅花鹿把擋住的怪頂回去，
   * 黃金鼠多撿水晶。e 已經被打倒的話控場就不用了。
   */
  function petAfterCorrect(e: Enemy) {
    if (!pet?.placed) return
    const sp = pet.spec, a = sp.ability
    const alive = S.enemies.includes(e) && e.hp > 0
    if (sp.role === 'control' && alive && inPetRange(e)) {
      const secs = lv(sp.secs)
      pet.act = 0.6
      if (a === 'slip') {
        e.chill = Math.max(e.chill, secs); e.chillF = Math.min(e.chillF < 1 && e.chill > 0 ? e.chillF : 1, lv(sp.chillF, true))
        pet.anim = { kind: 'throw', t: 0, dur: 0.7, tx: e.x, ty: e.y - 26, hit: false, fx: 'drop' }
        S.pops.push({ x: e.x - 10, y: e.y - 62, text: '滑倒了！', color: '#8fd8ff', life: 0.9 })
      } else if (a === 'lost') {
        e.lost = Math.max(e.lost ?? 0, secs)
        pet.anim = { kind: 'cast', t: 0, dur: 0.7, tx: e.x, ty: e.y - 26, hit: false, fx: 'leaf' }
        S.pops.push({ x: e.x - 10, y: e.y - 62, text: '迷路了？', color: '#e0b46a', life: 1 })
      } else if (a === 'pounce') {
        e.stun = Math.max(e.stun ?? 0, secs)
        pet.anim = { kind: 'swoop', t: 0, dur: 0.95, tx: e.x, ty: e.y - 26, hit: false, fx: 'claw' }
        S.pops.push({ x: e.x - 10, y: e.y - 62, text: '撲住了！', color: '#ffd9a0', life: 0.9 })
      }
    }
    if (a === 'push' && pet.guard && pet.guard.hp > 0) {
      // 梅花鹿：擋住的那隻（沒有就這條路上離牠最近、在牠前面一點的）頂回去
      const g = pet.guard
      const o = petHolding ?? S.enemies.find((x) => x.path === g.path && x.entered && g.dist - x.dist >= -4 && g.dist - x.dist < 60)
      if (o) {
        o.dist = Math.max(0, o.dist - lv(sp.push)); o.shake = 0.3; o.hitF = 0.08
        pet.anim = { kind: 'swipe', t: 0, dur: 0.45, tx: o.x, ty: o.y - 26, hit: false }
        S.pops.push({ x: o.x - 10, y: o.y - 62, text: '頂回去！', color: '#ffe08a', life: 0.9 })
        sparkAt(o.x, o.y - 24, 6, '255,230,160', 220)
      }
    }
    if (a === 'pick') {
      pet.pickFrac += lv(sp.pick)
      const n = Math.floor(pet.pickFrac)
      if (n > 0) {
        pet.pickFrac -= n
        pet.act = 0.6
        S.crystals += n
        petFx.push({ kind: 'gem', x: e.x, y: e.y - 40, vx: (pet.x - e.x) * 1.6, vy: (pet.y - 40 - e.y) * 1.6 - 120, life: 0.6, dur: 0.6, r: 6 })
        S.pops.push({ x: pet.x + 10, y: pet.y - 64, text: '+' + n, icon: 'crystal', color: '#8fd8ff', life: 0.9 })
        syncUI()
      }
    }
  }
  function petCast() {
    if (!pet?.placed || pet.spec.ability !== 'bless') return
    if (S.phase !== 'battle') return toast(`開戰後答對 ${lv(pet.spec.need, true) | 0} 題，就能放${pet.spec.skill}`)
    const need = Math.max(1, Math.round(lv(pet.spec.need, true)))
    if (pet.bless > 0) return toast(`${pet.spec.skill}還有 ${pet.bless} 題`)
    if (pet.energy < need) return toast(`再答對 ${need - pet.energy} 題就能放${pet.spec.skill}`)
    pet.energy = 0; pet.bless = pet.spec.blessN ?? 3; pet.act = 1
    ctx.audio.play('answer-correct')
    S.rings.push({ x: pet.x, y: pet.y - 30, r: 10, max: 90, life: 0.8, dur: 0.8, color: '#ffb3f0' })
    toast(`${pet.spec.skill}！接下來 ${pet.bless} 題，有一個錯的怪會變暗`)
    if (S.target) blessNow() // 正在問的這一題馬上就有
    syncPet()
  }
  const blessNeed = () => Math.max(1, Math.round(lv(pet?.spec.need, true)))
  /** 新的一題：祝福還有的話，挑一隻錯的怪變暗；領角鴞排好慢慢再念的時間 */
  function blessNow() {
    for (const e of S.enemies) e.dim = false
    owlAt = 0
    if (pet?.placed && pet.spec.ability === 'echo' && listening(S.target)) owlAt = performance.now() + 1700
    if (!pet || pet.bless <= 0 || !S.target) return
    const wrong = S.enemies.filter((e) => e.entered && e !== S.target)
    if (wrong.length < 2) return // 只剩一隻錯的就不幫，不然等於直接給答案
    const d = wrong[(Math.random() * wrong.length) | 0]
    d.dim = true
    pet.bless--
    pet.anim = { kind: 'cast', t: 0, dur: 0.7, tx: d.x, ty: d.y - 26, hit: false }
    petFx.push({ kind: 'rainbow', x: pet.x, y: pet.y - 40, x1: d.x, y1: d.y - 30, vx: 0, vy: 0, life: 0.9, dur: 0.9, r: 0 })
    syncPet()
  }
  /** 領角鴞：聽音題問出來 1.7 秒後慢慢再念一次；聽音幽靈進場先叫一聲 */
  function owlStep() {
    if (!pet?.placed || pet.spec.ability !== 'echo') return
    if (owlAt && performance.now() >= owlAt) {
      owlAt = 0
      if (listening(S.target) && !paused) {
        speak(S.target!.word.word, 0.55)
        pet.act = 0.8
        pet.anim = { kind: 'cast', t: 0, dur: 0.7, tx: pet.x, ty: pet.y - 60, hit: false, fx: 'note' }
        S.pops.push({ x: pet.x, y: pet.y - 74, text: '嗚～慢慢念', color: '#e8d6ff', life: 1.2 })
      }
    }
    if (ghostTold !== S.wave && S.enemies.some((e) => e.kind === 'ghost' && e.entered)) {
      ghostTold = S.wave
      pet.act = 0.8
      S.pops.push({ x: pet.x, y: pet.y - 74, text: '咕咕！聽音幽靈來了', color: '#e8d6ff', life: 1.6 })
      toast('領角鴞：聽音幽靈來了，注意聽！我會再慢慢念一次')
    }
  }
  /** 小蟻公主：軍營士兵倒下後多久站起來（剩幾成時間） */
  const petHeal = () => (pet?.placed && pet.spec.ability === 'heal' ? lv(pet.spec.heal, true) : 1)
  /** 綠蠵龜：怪走到城門，這場還能擋就擋下來（籠子不算） */
  function petShell(e: Enemy): boolean {
    if (!pet?.placed || pet.spec.ability !== 'shell' || pet.saves <= 0 || e.kind === 'cage') return false
    pet.saves--
    pet.act = 1
    pet.anim = { kind: 'cast', t: 0, dur: 0.7, tx: e.x, ty: e.y - 26, hit: false }
    S.rings.push({ x: pet.x, y: pet.y - 24, r: 12, max: 70, life: 0.6, dur: 0.6, color: '#7fe0b0' })
    S.pops.push({ x: layout.castle.x - 40, y: layout.castle.y - 70, text: '龜殼擋下來了！', color: '#9ff0c8', life: 1.3 })
    shakeCam(3, 0.12)
    ctx.audio.play('enemy-hit')
    syncPet()
    return true
  }
  function syncPet() {
    petEl.hidden = !PET_ON || !pet || S.phase === 'done'
    if (petEl.hidden || !pet) return
    const sp = pet.spec
    const need = blessNeed()
    let sub: string
    if (sp.ability === 'bless') sub = pet.bless > 0 ? `祝福中，還有 ${pet.bless} 題` : pet.energy >= need ? '能量滿了！點我' : `${sp.skill} ${pet.energy}/${need}`
    else if (!needsDeploy(sp)) sub = sp.skill
    else if (!pet.placed) sub = placing ? '點地圖上發亮的地方・再點我取消' : S.phase === 'build' ? `點我派出 ${iconImg('crystal', 13)}${sp.cost}` : '下一波備戰時派出'
    else if (sp.ability === 'shell') sub = `${sp.skill}・還能擋 ${pet.saves} 隻`
    else if (S.phase === 'build') sub = sp.home === 'castle' ? sp.skill : '點我換位置'
    else if (sp.ability === 'glide') sub = placing ? '點空地滑翔過去・再點我取消' : pet.glide > 0 ? '點我滑翔換位置' : sp.skill
    else sub = sp.skill
    const full = sp.ability === 'bless' && pet.energy >= need && pet.bless <= 0
    const ready = S.phase === 'build' && !pet.placed && !placing && needsDeploy(sp) && S.towers.length > 0
    petEl.className = 'td-pet' + (placing ? ' placing' : '') + (full ? ' full' : '') + (ready ? ' ready' : '') + (pet.snack ? ' snack' : '')
    petEl.innerHTML = `<button class="td-pet-go" aria-label="${pet.name}"><img src="${petUrl(pet.species, pet.lv, 'idle')}" alt=""><span><b>${pet.name}${pet.snack ? ' <em class="td-pet-snack">🍰加成</em>' : ''}</b><small>${sub}</small>`
      + (sp.ability === 'bless' ? `<i class="td-pet-bar"><u style="width:${Math.min(100, (pet.energy / need) * 100)}%"></u></i>` : '')
      + `</span></button>`
      + (ready ? `<i class="td-pet-tip">點我派${pet.name}上場！</i>` : '')
      + (S.phase === 'build' && S.wave === 1 && myPets.length ? '<button class="td-pet-sw">換夥伴</button>' : '')
    if (PARK) syncGuide()
  }
  /** 換夥伴：照六種角色分類，每隻寫出本事、等級、要幾顆水晶、有沒有點心加成 */
  function openPetPick() {
    const stageName = ['', '幼年', '少年', '成年']
    const row = (id: number, name: string, face: string, sp: PetSpec, stage: number, snack: string | null, mins: number) =>
      `<button class="td-pp${pet?.id === id ? ' on' : ''}${snack ? ' snack' : ''}" data-id="${id}"><img src="${face}" alt="">`
      + `<b>${name}<small class="td-pp-lv">${stage ? `${sp.name === name ? '' : sp.name + '・'}${stageName[stage]} ${stage} 級` : '代打'}</small></b>`
      + `<i class="td-pp-skill">${sp.skill}${needsDeploy(sp) ? `<span>${iconImg('crystal', 12)}${sp.cost}</span>` : '<span>不用水晶</span>'}</i>`
      + `<small class="td-pp-desc">${sp.desc}</small>`
      + (snack ? `<em class="td-pp-snack">🍰 點心加成：${BUFF_NAME[snack] ?? '吃過點心'}，能力強 ${Math.round((SNACK - 1) * 100)}%（還有 ${mins} 分鐘）</em>` : '')
      + `</button>`
    const groups = ROLE_ORDER.map((role) => {
      const list = myPets.filter((p) => PETS[p.species].role === role)
        .map((p) => row(p.id, p.name, petUrl(p.species, p.stage, 'idle'), PETS[p.species], p.stage, snackOf(p), snackMins(p)))
      if (role === 'learn') list.push(row(0, '露米', LUMI_FACE, LUMI, 0, null, 0))
      if (!list.length) return ''
      return `<div class="td-pp-group"><b class="td-pp-role">${ROLE_NAME[role]}<small>${ROLE_DESC[role]}</small></b><div class="td-pp-list">${list.join('')}</div></div>`
    }).join('')
    petPickEl.innerHTML = `<div class="td-pp-box"><b class="td-pp-h">帶誰上場？（一場一隻）</b>${groups}`
      + `<p class="td-pp-note">寵物島長大，戰場能力就變強；在寵物島吃了點心，這段時間上場還有點心加成。</p>`
      + `<button class="td-pp-x">關閉</button></div>`
    petPickEl.hidden = false
  }
  petEl.addEventListener('click', (ev) => {
    ev.stopPropagation(); ctx.audio.unlock()
    if ((ev.target as HTMLElement).closest('.td-pet-sw')) { ctx.audio.play('ui-tap'); return openPetPick() }
    if (!pet) return
    const sp = pet.spec
    if (sp.ability === 'bless') return petCast()
    if (!needsDeploy(sp)) return toast(`${pet.name}：${sp.desc}`)
    if (S.phase !== 'build') {
      if (pet.placed && sp.ability === 'glide' && pet.glide > 0) {
        placing = !placing
        if (placing) toast(`點一下路旁的空地，${pet.name}會滑翔過去（這一波還能 ${pet.glide} 次）`)
        ctx.audio.play('ui-tap')
        return syncPet()
      }
      return toast(pet.placed ? `${pet.name}正在幫忙：${sp.desc}` : `開戰中不能派，這一波打完、備戰時再點我`)
    }
    if (!pet.placed && S.crystals < sp.cost) return toast(`派${pet.name}要 ${sp.cost} 顆水晶，還差 ${sp.cost - S.crystals} 顆`)
    // 綠蠵龜站城堡前，點卡片直接派上去
    if (sp.home === 'castle') { if (!pet.placed) placePetAt(CASTLE_SPOT.x, CASTLE_SPOT.y); return }
    placing = !placing
    if (placing) { closeRing(); toast(sp.home === 'path' ? `點一下路上，把${pet.name}擺在那裡` : `點一下路旁的空地，把${pet.name}擺在那裡`) }
    ctx.audio.play('ui-tap')
    syncPet()
  })
  petEl.addEventListener('pointerdown', (ev) => ev.stopPropagation())
  petPickEl.addEventListener('click', (ev) => {
    ev.stopPropagation()
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('.td-pp')
    if (b && !b.disabled) {
      ctx.audio.play('ui-tap')
      if (pet?.placed && needsDeploy(pet.spec)) S.crystals += pet.spec.cost // 換掉已經擺好的就退水晶
      placing = false
      choosePet(Number(b.dataset.id) || null)
      syncUI()
    }
    if (b || (ev.target as HTMLElement).closest('.td-pp-x') || ev.target === petPickEl) petPickEl.hidden = true
  })
  petPickEl.addEventListener('pointerdown', (ev) => ev.stopPropagation())

  // ---------------------------------------------------------------- 波次
  function startWave() {
    if (S.phase !== 'build') return
    if (!S.towers.length) return toast('先蓋一座塔再開戰')
    // 地圖或怪物的圖還沒到就不開打（2026-10-10 Chuck：都開始打了地圖還沒出來）
    if (PARK && !parkReady()) return toast('地圖還在載入，馬上好…')

    const spec = rules.waves[Math.min(S.wave - 1, rules.waves.length - 1)]
    S.spawnQueue = []
    for (let i = 0; i < spec.count; i++) {
      S.spawnQueue.push({
        hp: spec.hp, speed: spec.speed,
        art: spec.art ?? (i % 2 ? 'goblinPurple' : 'goblinRed'),
        path: i % PATHS.length, boss: false, scale: 1,
        kind: (spec.kinds?.[i] ?? '') as EnemyKind,
      })
    }
    // 穿山甲：第二波起每波開打挖出水晶（第一波不挖，不然一擺下去就回本）
    if (pet) pet.glide = 1 // 鼯鼠每一波可以滑翔換一次位置
    if (pet?.placed && pet.spec.ability === 'dig' && S.wave > 1) {
      pet.act = 1.2
      pet.anim = { kind: 'dig', t: 0, dur: 1.1, tx: pet.x, ty: pet.y, hit: false }
      gainCrystals(lv(pet.spec.dig), pet.x, pet.y - 50)
    }
    placing = false
    if (pet && !pet.placed && needsDeploy(pet.spec) && !petTold) {
      petTold = true
      toast(`${pet.name}還在旁邊等！這一波打完，備戰時點左下角牠的卡片派牠上場`)
    }
    // 魔王在最後一波壓軸，單塔打不動，一定要集火
    if (rules.boss && S.wave === rules.waves.length) {
      S.spawnQueue.push({
        hp: rules.boss.hp, speed: rules.boss.speed, art: rules.boss.art,
        path: 0, boss: true, scale: rules.boss.scale, kind: '',
      })
    }
    S.spawnGap = spec.gap
    S.spawnTimer = 0
    S.phase = 'battle'
    S.selected = null
    // 開頭一次放三隻，場上才有得選；只有一隻的話點哪裡都對。
    // 每一條路各自算前導距離，同一條路上的才不會疊在一起。
    const lead = new Map<number, number>()
    for (let i = 0; i < 3; i++) {
      const path = S.spawnQueue[0]?.path ?? 0
      const n = lead.get(path) ?? 0
      lead.set(path, n + 1)
      spawnNext(Math.max(0, (2 - n) * LINE_SPACING))
    }
    // 小隊最後一隻是在起點出生的，下一隻要等牠走開一個隊距才能出來。
    // 以前這裡是 0：下一格就在同一個點再生一隻，只有一條路的地圖（第 3 關 S 形路）
    // 就變成兩隻怪整路疊在一起，兩塊字牌互相推來推去，一轉彎就甩——Chuck 2026-09-26 回報的「飄」。
    S.spawnTimer = LINE_SPACING / spec.speed
    ctx.audio.play('wave-start')
    if (PARK) {
      incoming = 3
      if (S.wave === 1) toast('怪從左邊路口進來了！看上面的中文，點寫著那個英文字的怪')
    }
    if (!S.hinted && !PARK) { S.hinted = true; toast('點怪物、或牠腳下的字牌，都算點到') }
    else if (!S.hinted && S.wave > 1) { S.hinted = true; toast('點怪物、或牠腳下的字牌，都算點到') }
    syncUI()
  }

  /**
   * 放一隻怪出來。`headStart` 是牠已經先走了多遠——開場一次放一小隊時，
   * 每隻的前導距離不同，牠們才會排成一列走進來，而不是全部疊在起點同一格上
   * （疊在一起會看起來像一隻怪掛了兩三個字牌）。
   */
  function spawnNext(headStart = 0) {
    const s = S.spawnQueue.shift()
    if (!s) return
    // 特殊怪的血量、速度、大小是乘在這一波原本的數字上（倍率見 data/enemies.ts）
    const k = s.kind ? ENEMIES[s.kind] : null
    addEnemy({
      ...s, dist: headStart,
      hp: Math.max(1, Math.round(s.hp * (k?.hpMul ?? 1))),
      speed: s.speed * (k?.speedMul ?? 1),
      scale: s.scale * (k?.scale ?? 1),
    })
  }

  /** 放一隻怪到路上。spawnNext、史萊姆分裂、魔王召喚都走這裡。 */
  function addEnemy(o: Spawn & { dist: number; child?: boolean }): Enemy | null {
    const word = freshWord(o.kind === 'ghost' && CAN_SPEAK ? 'listen' : undefined)
    if (!word) return null
    const p = pointAt(PATHS[o.path], o.dist)
    const e: Enemy = {
      word, path: o.path, dist: o.dist, hp: o.hp, maxHp: o.hp, speed: o.speed,
      art: o.art, scale: o.scale, boss: o.boss,
      frame: Math.random() * 7, blocked: false,
      px: 0, ptx: 0, ox: 0, ty: 0, pw: 0, tier: 0, laid: false, hold: 0, press: 0, good: 0, bad: 0, shake: 0,
      x: p.x, y: p.y, entered: p.x > ENTER_X && !!o.child,
      kind: o.kind, shield: o.kind === 'shield', shieldUsed: false, chill: 0, chillF: 1,
      tick: 0, tick2: 0, charging: 0, child: !!o.child,
    }
    S.enemies.push(e)
    return e
  }

  /**
   * 出題。只從「完全走進畫面的怪」裡選，而且原則上要有兩隻以上可選——
   * 場上只有一隻時點哪裡都會對，那就不是在讀字了。
   *
   * 但不能無限等：等超過 SOLO_GRACE 還是只有一隻，就照樣出題，
   * 否則那隻怪沒有人打得到，會白白走到城堡。
   */
  function pickQuestion() {
    const ready = S.enemies.filter((e) => e.entered)
    if (!ready.length) { S.target = null; return syncQuiz() }
    if (ready.length < 2 && S.idle < SOLO_GRACE) {
      S.target = null
      return syncQuiz()
    }
    S.idle = 0
    // 快進城、箭塔又打不到的怪先問：答對了英雄才有機會出手。不然題目常常問遠方的怪，
    // 小朋友眼看門口那隻走進去、英雄卻沒動，看起來像英雄壞掉。只換問哪一隻，不加傷害。
    const danger = ready.filter((e) => heroReaches(e) && !towerCovers(e))
    S.target = danger.length
      ? danger.reduce((a, b) => (Math.hypot(GATE.x - a.x, GATE.y - a.y) <= Math.hypot(GATE.x - b.x, GATE.y - b.y) ? a : b))
      : ready[(Math.random() * ready.length) | 0]
    S.asked++
    S.askedAt = performance.now()
    blessNow()
    // 聽音幽靈：不給中文，直接念給你聽
    S.replays = 0
    if (listening(S.target)) speak(S.target.word.word)
    syncQuiz()
  }

  /**
   * 聽音題沒聽清楚的救援（2026-11-06 Chuck：一開始沒聽到就沒了）：
   * 題目上方的「🔊 再聽一次」大鈕隨時可按、點題目框也會再念；
   * 另外 5 秒、10 秒還沒答就自動再念一次（最多兩次，不要一直吵）。
   */
  function autoReplay() {
    if (!listening(S.target) || paused || S.replays >= 2) return
    if (performance.now() - S.askedAt > 5000 * (S.replays + 1)) {
      S.replays++
      speak(S.target!.word.word)
    }
  }

  // ---------------------------------------------------------------- 作答
  function tapEnemy(e: Enemy) {
    if (S.phase !== 'battle' || !S.target || S.cooldown > 0) return
    if (e.dim) { S.pops.push({ x: e.x, y: e.y - 46, text: '不是牠', color: '#ffd9f4', life: 0.8 }); return }
    e.press = PRESS
    const ms = Math.round(performance.now() - S.askedAt)
    const correct = e === S.target
    S.cooldown = ANSWER_COOLDOWN

    // 遊戲只回報發生了什麼，不算錢也不算經驗——那是 core 的事
    ctx.report({ wordId: S.target.word.id, skill: listening(S.target) ? 'listen' : 'recognize', correct, ms, combo: S.combo })

    if (correct) {
      S.correct++; S.combo++
      e.good = 0.45
      buzz(14)
      ctx.audio.play('answer-correct')
      gainCrystals(CRYSTAL.perCorrect, e.x, e.y - 58)
      if (pet?.placed && pet.spec.ability === 'bless' && pet.bless <= 0) { pet.energy = Math.min(blessNeed(), pet.energy + 1); syncPet() }
      S.rings.push({ x: e.x, y: e.y - 20, r: 16, max: 56, life: 0.42, dur: 0.42, color: '#ffe08a' })
      volley(e)
      petAfterCorrect(e)
      // 聽音幽靈答對不再念剛點的字：孩子會以為那是下一題（#138），下一題馬上會念
      if (e.kind !== 'ghost') speak(e.word.word)
    } else {
      S.combo = 0
      e.bad = 0.5; e.shake = 0.35
      buzz(55)
      ctx.audio.play('answer-wrong')
      S.pops.push({ x: e.x, y: e.y - 46, text: '✗', color: '#ffb4b0', life: 0.8 })
      pickQuestion()
    }
    syncUI()
  }

  /**
   * 齊射：射程涵蓋到這隻怪的塔全部打它一次，同時開火的塔越多傷害越高。
   *
   * 職業在這裡進場，而且**只**在這裡進場：它改的是這一發怎麼分配，
   * 不是玩家有多強（理由見 data/jobs.ts）。騎士把整發壓在被點到的那隻身上，
   * 法師把同一發散到附近幾隻。塔的傷害、集火倍率、水晶收入都不受職業影響。
   */
  function volley(e: Enemy) {
    const hits: Tower[] = []
    let base = 0
    for (const t of S.towers) {
      const spec = TOWERS[t.kind]
      if (!spec.damage || !inRange(t, e.x, e.y)) continue
      const s = SLOTS[t.slot]
      hits.push(t)
      // 砲台打魔王特別痛（data/towers.ts 的 bossMul）
      base += towerDamage(t) * (e.boss && spec.bossMul ? spec.bossMul : 1)
      S.shots.push({ x0: s.x, y0: s.y - 20, x1: e.x, y1: e.y - 24, life: 0.22, color: SHOT_COLOR[t.kind] })
    }

    // 寵物（藍鵲、小火龍）：打得到就一起打。可以幫忙破盾，但不加集火倍率（平衡測試：加了太強）
    const petDmg = petShot(e)
    base += petDmg
    // 英雄守城：箭塔都打不到、怪又走到城堡前面，英雄自己出手（見 data/towers.ts 的 HERO）
    const guard = !hits.length && !petDmg && heroReaches(e)
    if (guard) base += HERO.damage
    const shooters = hits.length + (guard ? 1 : 0) + (petDmg ? 1 : 0)

    if (!shooters) {
      S.pops.push({ x: e.x, y: e.y - 40, text: '沒有塔打得到', color: '#ffd9a0', life: 1.2 })
      pickQuestion()
      return
    }

    ctx.audio.play('volley')
    // 英雄只在自己出手（guard）時衝出去；箭塔打的那一下，他在城堡旁原地揮一下就好
    if (guard) hero.strike(e.x, e.y)
    else hero.cheer(e.x)

    // 盾（盾牌兵、魔王冰盾）：只有一座塔打到，這一發只打破盾；
    // 兩座以上一起打、或砲台打到，盾直接碎掉、照樣扣血。
    if (e.shield) {
      e.shield = false
      e.shake = 0.3
      S.rings.push({ x: e.x, y: e.y - 24, r: 10, max: 54, life: 0.45, dur: 0.45, color: '#d8ecff' })
      const smash = shooters >= 2 || hits.some((t) => TOWERS[t.kind].breaksShield)
      if (!smash) {
        S.pops.push({ x: e.x, y: e.y - 46, text: '盾破了！再答一次', color: '#d8ecff', life: 1.3 })
        impact(e, 1, '216,236,255', false)
        ctx.audio.play('enemy-hit')
        pickQuestion()
        return
      }
      S.pops.push({ x: e.x, y: e.y - 64, text: '盾碎了！', color: '#d8ecff', life: 1 })
    }

    const mult = 1 + FOCUS_STEP * Math.min(FOCUS_MAX, Math.max(0, shooters - (petDmg ? 1 : 0) - 1))
    const total = Math.round(base * mult)
    const job = JOB_EFFECT[ctx.job] ?? JOB_EFFECT.knight

    // 主目標。騎士的專長寫在 bossBonus：打魔王特別痛，打小兵跟沒職業一樣。
    const boss = e.boss ? job.bossBonus : 1
    const main = Math.max(1, Math.round(total * job.focus * boss))
    const dead = new Set<Enemy>()
    e.hp -= main
    S.pops.push({ x: e.x + 18, y: e.y - 40, text: '-' + main, color: '#fff', life: 0.9 })
    if (guard) S.pops.push({ x: e.x + 18, y: e.y - 22, text: '英雄守城', color: '#9fd0ff', life: 1 })
    if (mult > 1)
      S.pops.push({ x: e.x + 18, y: e.y - 22, text: '集火 ×' + mult.toFixed(1), color: '#ffd05a', life: 1 })
    if (e.hp <= 0) dead.add(e)
    if (petDmg) petBurn(e, Math.round(petDmg * mult), dead)
    impact(e, shooters, hits.length ? (SHOT_COLOR[hits[0].kind] ?? '255,240,190') : '159,208,255', e.hp <= 0)

    // 冰霜塔：打到的那隻凍慢一陣子
    for (const t of hits) {
      const ch = TOWERS[t.kind].chill
      if (!ch) continue
      e.chill = Math.max(e.chill, ch.seconds)
      e.chillF = ch.factor
    }

    const near = (radius: number, max: number) => S.enemies
      .filter((o) => o !== e && o.entered && !dead.has(o))
      .map((o) => ({ o, d: Math.hypot(o.x - e.x, o.y - e.y) }))
      .filter((x) => x.d <= radius)
      .sort((a, b) => a.d - b.d)
      .slice(0, max)

    // 魔法塔：同一發散給旁邊幾隻（跟法師職業的濺射分開算，兩個會疊）
    const mages = hits.filter((t) => TOWERS[t.kind].splash)
    if (mages.length) {
      const sp = TOWERS[mages[0].kind].splash!
      const dmg = Math.max(1, Math.round(mages.reduce((n, t) => n + towerDamage(t) * sp.share, 0) * mult))
      const list = near(sp.radius, sp.max)
      if (list.length) S.rings.push({ x: e.x, y: e.y - 20, r: 16, max: sp.radius, life: 0.5, dur: 0.5, color: '#d6a0ff' })
      for (const { o } of list) {
        o.hp -= dmg
        o.shake = 0.25
        o.hitF = 0.08
        sparkAt(o.x, o.y - 24, 3, '214,160,255', 180)
        S.pops.push({ x: o.x + 14, y: o.y - 34, text: '-' + dmg, color: '#e2c2ff', life: 0.8 })
        if (o.hp <= 0) dead.add(o)
      }
    }

    // 濺射。只打已經進場的怪，近的先吃，最多 splashMax 隻——
    // 不設上限的話後面幾關一發就清場，法師會變成唯一解。
    if (job.splash > 0 && job.splashShare > 0) {
      const list = near(job.splash, job.splashMax)
      if (list.length) {
        const dmg = Math.max(1, Math.round(total * job.splashShare))
        S.rings.push({ x: e.x, y: e.y - 20, r: 20, max: job.splash, life: 0.5, dur: 0.5, color: '#9fd0ff' })
        for (const { o } of list) {
          o.hp -= dmg
          o.shake = 0.25
          o.hitF = 0.08
          sparkAt(o.x, o.y - 24, 3, '159,208,255', 180)
          S.pops.push({ x: o.x + 14, y: o.y - 34, text: '-' + dmg, color: '#9fd0ff', life: 0.8 })
          if (o.hp <= 0) dead.add(o)
        }
      }
    }

    if (dead.size) {
      ctx.audio.play('enemy-die')
      for (const d of dead) {
        gainCrystals(d.boss ? CRYSTAL.perKill * 5 : CRYSTAL.perKill, d.x, d.y - 70)
        killEnemy(d)
        if (d.kind === 'slime' && !d.child) splitSlime(d)
        if (d.kind === 'cage') toast('救出露米了！🧚')
      }
      // 整關最後一隻倒下，或打倒魔王：加重收尾（結算畫面晚一點點才出來，讓這一下演完）
      const boss = [...dead].find((d) => d.boss)
      if (S.wave >= rules.waves.length && !S.spawnQueue.length && !S.enemies.length) {
        bigFinish((boss ?? e).x, (boss ?? e).y, true)
        finaleT = fx.slow(1) > 0 ? 0.9 : 0.35
      } else if (boss) bigFinish(boss.x, boss.y, false)
    } else ctx.audio.play('enemy-hit')
    pickQuestion()
  }

  /** 史萊姆倒下分成兩隻小的，各帶一個新字 */
  function splitSlime(d: Enemy) {
    for (const off of [14, -20]) {
      addEnemy({
        kind: 'slime', hp: Math.max(1, Math.round(d.maxHp * SLIME_CHILD_HP)), speed: d.speed * SLIME_CHILD_SPEED, art: d.art,
        path: d.path, boss: false, scale: d.scale * 0.7, dist: Math.max(0, d.dist + off), child: true,
      })
    }
    S.rings.push({ x: d.x, y: d.y - 18, r: 8, max: 46, life: 0.45, dur: 0.45, color: '#8fe08a' })
    S.pops.push({ x: d.x, y: d.y - 56, text: '分裂了！', color: '#b8f0a8', life: 1.1 })
  }

  /** 治療巫師：幫旁邊的怪補血 */
  function shamanHeal(w: Enemy) {
    let n = 0
    for (const o of S.enemies) {
      if (o === w || o.hp >= o.maxHp || Math.hypot(o.x - w.x, o.y - w.y) > SHAMAN.radius) continue
      const add = Math.max(1, Math.round(o.maxHp * SHAMAN.heal))
      o.hp = Math.min(o.maxHp, o.hp + add)
      S.pops.push({ x: o.x + 12, y: o.y - 50, text: '+' + add, color: '#9de8a0', life: 0.8 })
      n++
    }
    if (n) S.rings.push({ x: w.x, y: w.y - 20, r: 14, max: SHAMAN.radius, life: 0.6, dur: 0.6, color: '#9de8a0' })
  }

  /** 魔王招式（data/enemies.ts 的 BOSS_SKILL）：召喚小狼、冰盾、衝刺 */
  function bossSkills(b: Enemy, dt: number) {
    const skills = rules.boss?.skills ?? []
    if (!b.entered || !skills.length) return
    if (skills.includes('summon')) {
      b.tick += dt
      if (b.tick >= BOSS_SKILL.summonEvery && S.enemies.length < 9) {
        b.tick = 0
        const spec = rules.waves[Math.min(S.wave - 1, rules.waves.length - 1)]
        for (let i = 0; i < 2; i++) {
          addEnemy({
            kind: 'wolf', hp: Math.max(1, Math.round(spec.hp * ENEMIES.wolf.hpMul)), speed: spec.speed * ENEMIES.wolf.speedMul,
            art: 'goblinRed', path: b.path, boss: false, scale: ENEMIES.wolf.scale, dist: Math.max(0, b.dist - 40 - i * 45),
          })
        }
        S.pops.push({ x: b.x, y: b.y - 96, text: '召喚小狼！', color: '#ffb48a', life: 1.3 })
        S.rings.push({ x: b.x, y: b.y - 30, r: 20, max: 80, life: 0.6, dur: 0.6, color: '#ff9a6a' })
      }
    }
    if (skills.includes('charge')) {
      if (b.charging > 0) b.charging -= dt
      else if ((b.tick2 += dt) >= BOSS_SKILL.chargeEvery) {
        b.tick2 = 0
        b.charging = BOSS_SKILL.chargeSeconds
        S.pops.push({ x: b.x, y: b.y - 96, text: '衝刺！', color: '#ffb48a', life: 1.1 })
      }
    }
    if (skills.includes('shield') && !b.shieldUsed && b.hp <= b.maxHp / 2) {
      b.shieldUsed = true
      b.shield = true
      S.pops.push({ x: b.x, y: b.y - 96, text: '冰盾！', color: '#d8ecff', life: 1.3 })
      S.rings.push({ x: b.x, y: b.y - 30, r: 20, max: 70, life: 0.6, dur: 0.6, color: '#d8ecff' })
    }
  }

  /**
   * 用一個道具。
   *
   * 容器負責「有沒有這個道具、用掉之後要寫回哪裡」，遊戲只負責「效果長什麼樣」——
   * 跟金幣一樣，遊戲碰不到背包，它只知道有人叫它做一件事。
   * 回傳 false 代表現在用了會浪費（例如血是滿的），容器就不會把道具扣掉。
   */
  function useItem(id: string): boolean {
    if (S.phase === 'done') return false
    switch (id) {
      case 'slow-30': {
        if (S.phase !== 'battle') { toast('開戰之後才用得到，不然會浪費'); return false }
        if (S.buffs.some((b) => b.id === id)) { toast('地面已經結霜了，等它退了再用'); return false }
        S.buffs.push({ id, icon: 'frost', name: '寒霜', left: SLOW_SECONDS, dur: SLOW_SECONDS })
        toast('地面結霜了，怪走得很慢')
        // 從城堡往外掃一圈，讓人看得出來是整片地結霜，不是只有一個點
        S.rings.push({ x: layout.castle.x - 200, y: (layout.land.r0 + layout.land.r1) * 32,
          r: 20, max: 900, life: 1.1, dur: 1.1, color: '#9fd0ff' })
        for (const e of S.enemies) {
          S.rings.push({ x: e.x, y: e.y - 18, r: 6, max: 46, life: 0.55, dur: 0.55, color: '#bfe6ff' })
          S.pops.push({ x: e.x, y: e.y - 52, text: '', icon: 'frost', color: '#bfe6ff', life: 0.9 })
        }
        ctx.audio.play('explosion')
        syncUI()
        return true
      }
      case 'heal-5':
        if (S.hp >= rules.castleHp) { toast('城堡是滿血的，留著下次用'); return false }
        S.hp = Math.min(rules.castleHp, S.hp + 5)
        toast('城牆補好了')
        // 修士的治療特效，素材包裡本來就有（見 tools/build-td-art.py）
        S.fx.push({ kind: 'heal', x: layout.castle.x - 6, y: layout.castle.y - 54, t: 0, dur: 0.9, size: 190 })
        S.pops.push({ x: layout.castle.x - 40, y: layout.castle.y - 70, text: '+5', icon: 'heart', color: '#9de8a0', life: 1.2 })
        ctx.audio.play('tower-build')
        syncUI()
        return true
      case 'crystal-40': {
        // 一顆一顆冒出來，比一個 +40 有感
        for (let i = 0; i < 8; i++)
          S.pops.push({ x: layout.castle.x - 150 + Math.random() * 180,
            y: layout.castle.y - 60 - Math.random() * 60, text: '', icon: 'crystal', color: '#8fd8ff', life: 0.7 + i * 0.09 })
        gainCrystals(40, layout.castle.x - 60, layout.castle.y - 110)
        toast('補給到了，多蓋一座塔吧')
        return true
      }
      default:
        return false
    }
  }

  function killEnemy(e: Enemy) {
    const i = S.enemies.indexOf(e)
    if (i >= 0) S.enemies.splice(i, 1)
    if (S.target === e) S.target = null
  }

  // ---------------------------------------------------------------- 蓋塔拆塔
  function tapSlot(idx: number) {
    if (S.phase !== 'build') return
    const existing = S.towers.find((t) => t.slot === idx)
    if (existing) {
      // 兩段式：先選取看射程，再按拆除，免得手滑就拆掉
      S.selected = S.selected === idx ? null : idx
      syncUI()
      return
    }
    S.selected = null
    const spec = TOWERS[S.picked]
    // 限定建築關：最多蓋幾座
    const cap = rules.side?.maxTowers
    if (cap && S.towers.length >= cap) return toast(`這一關最多只能蓋 ${cap} 座塔，想清楚蓋哪裡！`)
    if (S.crystals < spec.cost) return toast('水晶不夠，還差 ' + (spec.cost - S.crystals) + ' 顆')
    S.crystals -= spec.cost
    const t: Tower = { slot: idx, kind: S.picked, soldier: null, builtAtWave: S.wave, level: 1 }
    if (S.picked === 'barracks') t.soldier = makeSoldier(idx, 1)
    S.towers.push(t)
    ctx.audio.play('tower-build')
    syncUI()
  }

  /** 塔升級（data/towers.ts 的 UPGRADE）。跟蓋塔一樣只在備戰的時候能按。 */
  function upgradeTower(idx: number) {
    if (S.phase !== 'build') return
    const t = S.towers.find((x) => x.slot === idx)
    if (!t) return
    const cost = upgradeCost(t.kind, t.level)
    if (!cost) return toast('已經升到最高級了')
    if (S.crystals < cost) return toast('水晶不夠，還差 ' + (cost - S.crystals) + ' 顆')
    S.crystals -= cost
    t.level++
    if (t.kind === 'barracks') t.soldier = makeSoldier(idx, t.level)
    const s = SLOTS[idx]
    S.rings.push({ x: s.x, y: s.y - 40, r: 14, max: 60, life: 0.5, dur: 0.5, color: '#ffe08a' })
    S.pops.push({ x: s.x, y: s.y - 96, text: `升級！Lv.${t.level}`, color: '#ffe08a', life: 1.2 })
    ctx.audio.play('tower-build')
    syncUI()
  }

  function sellSelected() {
    if (S.phase !== 'build' || S.selected === null) return
    const i = S.towers.findIndex((t) => t.slot === S.selected)
    if (i < 0) return
    const t = S.towers[i]
    // 這一波還沒開打全額退，打過仗的退一半。小朋友需要能安心亂試。
    const back = refundOf(spentOn(t.kind, t.level), t.builtAtWave < S.wave)
    S.crystals += back
    S.towers.splice(i, 1)
    S.selected = null
    ctx.audio.play('tower-sell')
    toast('拆掉了，退回 ' + back + ' 顆水晶')
    syncUI()
  }

  /**
   * 士兵要站在路的哪一點。
   *
   * 原本是「離軍營最近的路點」，結果士兵常常站在沒有任何箭塔罩得到的地方，
   * 怪纏在那裡誰也打不到。這不是個案：魔王關八個塔位裡有五個是這種。
   *
   * 現在改成在軍營走得到的範圍內，挑**被最多箭塔罩到**的那一點，
   * 一樣近的就挑離軍營近的。附近完全沒有箭塔罩得到（例如開場還沒蓋塔）
   * 就退回最近的路點。士兵每次重生都會重算，所以後來才蓋的箭塔
   * 會把士兵吸進火力網裡，玩家亂放也不會白放。
   */
  function makeSoldier(slotIdx: number, lv: number): Soldier {
    const s = SLOTS[slotIdx]
    const shooters = S.towers.filter((t) => TOWERS[t.kind].damage > 0)
    // 跟 data/levels.ts 的 volleyOf 用同一個判定，不然難度算出來的跟實際打到的會不一樣
    const covered = (px: number, py: number) =>
      shooters.reduce((n, t) => n + (inRange(t, px, py) ? 1 : 0), 0)

    type Spot = { score: number; d: number; x: number; y: number; path: number; dist: number }
    const spots: Spot[] = []
    PATHS.forEach((pts, pi) => {
      for (let d = 0; d < PATH_LEN[pi]; d += 6) {
        const p = pointAt(pts, d)
        spots.push({
          score: covered(p.x, p.y), d: Math.hypot(p.x - s.x, p.y - s.y),
          x: p.x, y: p.y, path: pi, dist: d,
        })
      }
    })
    // 走得到而且真的有箭塔罩得到的點優先；一個都沒有就退回最近的點。
    const reachable = spots.filter((sp) => sp.d <= SOLDIER_REACH && sp.score > 0)
    const pool = reachable.length ? reachable : spots
    const b = pool.reduce((a, c) => (c.score > a.score || (c.score === a.score && c.d < a.d) ? c : a))
    const maxHp = Math.round(TOWERS.barracks.soldierHp! * UPGRADE.soldierHp[lv - 1])
    return { x: b.x, y: b.y, path: b.path, dist: b.dist, hp: maxHp, maxHp, lv, respawn: 0 }
  }

  // ---------------------------------------------------------------- 每幀
  function update(dt: number) {
    S.t += dt
    hero.update(dt)
    if (S.cooldown > 0) S.cooldown -= dt

    if (S.phase === 'battle') {
      S.spawnTimer -= dt
      // 場上少於兩隻就提前把下一隻放出來。整波的怪數不變，所以難度不變，
      // 但玩家不會再遇到「只剩一隻卻不能打，只能看著牠走」的空窗。
      const alive = S.enemies.length
      if (S.spawnQueue.length && (S.spawnTimer <= 0 || alive < 2)) {
        spawnNext()
        S.spawnTimer = alive < 2 ? Math.min(S.spawnGap, 0.8) : S.spawnGap
      }

      const soldiers = S.towers.map((t) => t.soldier).filter((s): s is Soldier => !!s && s.hp > 0)
      if (pet?.guard && pet.guard.hp > 0) soldiers.push(pet.guard)
      petHolding = null

      for (const e of [...S.enemies]) {
        e.frame = (e.frame + dt * 7) % 7
        for (const k of ['press', 'good', 'bad', 'shake'] as const) if (e[k] > 0) e[k] -= dt

        let blocker: Soldier | null = null
        // 蝙蝠會飛，士兵擋不住
        for (const sd of e.kind === 'bat' ? [] : soldiers) {
          if (sd.path !== e.path) continue
          const gap = sd.dist - e.dist
          if (gap >= -4 && gap < TOWERS.barracks.blockRadius!) blocker = sd
        }
        e.blocked = !!blocker
        if (blocker && blocker === pet?.guard) petHolding = e
        // 士兵是「纏住」不是「擋死」。擋死會產生一個修不掉的壞情況：
        // 卡點如果在所有箭塔的射程外，那隻怪就永遠停在那裡，誰也打不到牠。
        // 拖慢之後怪再慢也一定會走進箭塔的範圍，那個壞情況就消失了，
        // 而軍營原本的用處（替你爭取時間）完全保留。
        if (blocker) blocker.hp -= dt * 9
        if (e.chill > 0) e.chill -= dt
        if (e.kind === 'shaman' && e.entered && (e.tick += dt) >= SHAMAN.every) { e.tick = 0; shamanHeal(e) }
        if (e.boss) bossSkills(e, dt)
        const held = blocker ? blocker.slow ?? UPGRADE.soldierSlow[blocker.lv - 1] : 1
        const chill = e.chill > 0 ? e.chillF : 1
        const rush = e.charging > 0 ? BOSS_SKILL.chargeSpeed : 1
        if (e.stun && e.stun > 0) e.stun -= dt
        if (e.lost && e.lost > 0) {
          // 枯葉蝶：迷路往回走（不會退出起點）
          e.lost -= dt
          e.dist = Math.max(0, e.dist - e.speed * 0.7 * dt)
        } else if (!(e.stun && e.stun > 0)) e.dist += e.speed * held * slowFactor() * chill * rush * dt

        const p = pointAt(PATHS[e.path], e.dist)
        e.x = p.x; e.y = p.y
        if (!e.entered && e.x > ENTER_X) e.entered = true

        if (e.dist >= PATH_LEN[e.path] && rules.side?.kind === 'gold') {
          // 金幣哥布林溜走了：不扣血
          S.pops.push({ x: layout.castle.x - 40, y: layout.castle.y - 70, text: '溜走了', color: '#f2c230', life: 1.1 })
          killEnemy(e)
          syncUI()
        } else if (e.dist >= PATH_LEN[e.path] && petShell(e)) {
          killEnemy(e)
          syncUI()
        } else if (e.dist >= PATH_LEN[e.path]) {
          // 露米的籠子走到城堡＝這一關輸了
          S.hp -= e.kind === 'cage' ? S.hp : e.boss ? 3 : 1
          ctx.audio.play('castle-hit')
          S.pops.push({ x: layout.castle.x - 40, y: layout.castle.y - 70, text: '-1', icon: 'heart', color: '#ff9a94', life: 1.1 })
          killEnemy(e)
          syncUI()
        }
      }

      for (const t of S.towers) {
        if (t.kind !== 'barracks' || !t.soldier) continue
        if (t.soldier.hp <= 0) {
          t.soldier.respawn += dt
          if (t.soldier.respawn > 6 * petHeal()) {
            t.soldier = makeSoldier(t.slot, t.level)
            // 小蟻公主：螞蟻救護隊扶起來的
            if (petHeal() < 1 && pet) {
              pet.act = 0.8
              pet.anim = { kind: 'cast', t: 0, dur: 0.7, tx: t.soldier.x, ty: t.soldier.y - 26, hit: false }
              S.pops.push({ x: t.soldier.x, y: t.soldier.y - 50, text: '螞蟻救護隊！', color: '#ffd08a', life: 1 })
              sparkAt(t.soldier.x, t.soldier.y - 20, 6, '255,210,140', 160)
            }
          }
        }
      }

      // 黑熊被打倒：過一陣子自己爬起來（寵物不會真的受傷）
      if (pet?.guard && pet.guard.hp <= 0 && (pet.guard.respawn += dt) > (pet.spec.respawn ?? 6)) {
        pet.guard.hp = pet.guard.maxHp; pet.guard.respawn = 0; pet.act = 0.8
        S.pops.push({ x: pet.x, y: pet.y - 60, text: '爬起來了！', color: '#ffe08a', life: 1 })
      }
      if (!S.target) { S.idle += dt; pickQuestion() }
      else S.idle = 0

      if (S.hp <= 0) return finish(false)
      if (!S.spawnQueue.length && !S.enemies.length) {
        if (S.wave >= rules.waves.length) {
          if (finaleT <= 0) return finish(true)   // 最後一擊的慢動作演完才結算
        } else {
          S.wave++
          S.phase = 'build'
          S.target = null
          gainCrystals(CRYSTAL.perWave, layout.castle.x - 60, layout.castle.y - 100)
          syncUI(); syncQuiz()
        }
      }
    }

    // 狀態倒數。停在備戰畫面的時候不扣，不然玩家在蓋塔它就默默退光了。
    if (S.phase === 'battle') {
      for (const b of S.buffs) b.left -= dt
      const before = S.buffs.length
      S.buffs = S.buffs.filter((b) => b.left > 0)
      if (S.buffs.length !== before) { toast('寒霜退了'); syncUI() }
    }
    S.fx = S.fx.filter((f) => (f.t += dt) < f.dur)
    if (pet && pet.act > 0) pet.act -= dt
    petStep(dt)

    S.shots = S.shots.filter((s) => (s.life -= dt) > 0)
    S.pops = S.pops.filter((p) => { p.life -= dt; p.y -= dt * 22; return p.life > 0 })
    S.rings = S.rings.filter((r) => (r.life -= dt) > 0)
  }

  function finish(win: boolean) {
    if (S.phase === 'done') return
    S.phase = 'done'
    elTray.hidden = true
    elLore.hidden = true
    ctx.audio.play(win ? 'victory' : 'defeat')
    const acc = S.asked ? Math.round((S.correct / S.asked) * 100) : 0
    const after = win ? storyAfter(level) : []
    const done = () => ctx.finish({
      win,
      survival: Math.max(0, S.hp) / rules.castleHp,
      detail: win
        ? `${rules.waves.length} 波全部擋下來，正確率 ${acc}%，城堡還剩 ${S.hp} 滴血。`
        : `撐到第 ${S.wave} 波，正確率 ${acc}%。塔集中一點，或用軍營把怪擋久一些。`,
    })
    // 打贏魔王、打完一章：先演一小段劇情再進結算（每關只自動演一次）
    if (after.length && !seenStory('after')) showStory(after, () => { markStory('after'); done() })
    else done()
  }

  // ---------------------------------------------------------------- 字牌排版
  // 規則本身在 plates.ts（純幾何，量得出來），這裡只負責量字寬和挑出該排的怪。
  function layoutPlates() {
    c2d.font = PLATE_FONT
    const list = S.enemies.filter((e) => e.entered)
    for (const e of list) e.pw = Math.max(58, c2d.measureText(e.word.word).width + 24)
    runPlateLayout(list, PLATE_RULES)
  }

  // ---------------------------------------------------------------- 畫面
  function roundRect(x: number, y: number, w: number, h: number, r: number) {
    c2d.beginPath()
    c2d.moveTo(x + r, y)
    c2d.arcTo(x + w, y, x + w, y + h, r)
    c2d.arcTo(x + w, y + h, x, y + h, r)
    c2d.arcTo(x, y + h, x, y, r)
    c2d.arcTo(x, y, x + w, y, r)
    c2d.closePath()
  }

  function buildTerrain() {
    const c = document.createElement('canvas')
    c.width = W; c.height = H
    const g = c.getContext('2d')!
    const water = skinned('water'), tiles = skinned('tiles')
    if (water?.complete) {
      g.fillStyle = g.createPattern(water, 'repeat')!
      g.fillRect(0, 0, W, H)
    } else { g.fillStyle = '#2a5b8f'; g.fillRect(0, 0, W, H) }

    const tile = (sc: number, sr: number, dx: number, dy: number) => {
      if (tiles?.complete) g.drawImage(tiles, sc * 64, sr * 64, 64, 64, dx, dy, 64, 64)
    }

    // 圖塊是 4×4 的接邊組：欄 0/1/2/3 是左/中/右/單，列 0/1/2/3 是上/中/下/單。
    // 島的左右刻意都用「中」，讓陸地跑出畫面外，怪才有地方走進來。
    for (let r = layout.land.r0; r <= layout.land.r1; r++) {
      const sr = r === layout.land.r0 ? 0 : r === layout.land.r1 ? 2 : 1
      for (let c2 = 0; c2 < COLS; c2++) tile(1, sr, c2 * TILE, r * TILE)
    }
    // 高地用第二組（欄 5~8）：上排的草下緣就是石壁起點，下排接石壁底的崖腳
    for (const p of layout.plateaus) {
      for (let r = p.r0; r <= p.r1; r++) {
        const sr = r === p.r0 ? 3 : 5
        for (let c3 = p.c0; c3 <= p.c1; c3++) {
          const sc = p.c0 === p.c1 ? 8 : c3 === p.c0 ? 5 : c3 === p.c1 ? 7 : 6
          tile(sc, sr, c3 * TILE, r * TILE)
        }
      }
    }
    // 這套圖塊沒有土路磚，所以路用「被踩禿的草」表現
    g.lineCap = 'round'; g.lineJoin = 'round'
    for (const pts of PATHS) {
      for (const [w, color] of [[54, 'rgba(122,100,54,.45)'], [40, 'rgba(198,170,112,.55)'], [26, 'rgba(216,192,138,.45)']] as [number, string][]) {
        g.lineWidth = w; g.strokeStyle = color
        g.beginPath(); g.moveTo(pts[0].x, pts[0].y)
        for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y)
        g.stroke()
      }
    }
    terrain = c
  }

  function shadow(x: number, y: number, rx: number) {
    c2d.fillStyle = 'rgba(20,40,20,.22)'
    c2d.beginPath(); c2d.ellipse(x, y, rx, rx * 0.38, 0, 0, 7); c2d.fill()
  }

  function bar(x: number, y: number, w: number, h: number, pct: number, color: string) {
    c2d.fillStyle = 'rgba(0,0,0,.5)'; c2d.fillRect(x - 1, y - 1, w + 2, h + 2)
    c2d.fillStyle = color; c2d.fillRect(x, y, Math.max(0, w * pct), h)
  }

  /**
   * 地圖還沒下載完的時候畫這個。以前這裡只是一塊純綠色，看起來就像壞掉的地圖，
   * 小朋友會以為關卡本來就長這樣；寫一句話出來才知道是在等。
   */
  function drawLoadingField() {
    c2d.fillStyle = '#6ea84f'; c2d.fillRect(0, 0, W, H)
    c2d.save()
    // 蓋塔位的虛線圈也畫在這片綠色上，字直接寫上去會跟它們糊在一起，
    // 所以墊一塊深色底再寫。
    c2d.font = 'bold 30px system-ui, sans-serif'
    c2d.textAlign = 'center'; c2d.textBaseline = 'middle'
    const t = '地圖載入中…'
    const w = c2d.measureText(t).width + 56
    c2d.fillStyle = 'rgba(20,30,20,.6)'
    roundRect(W / 2 - w / 2, H / 2 - 27, w, 54, 27); c2d.fill()
    c2d.fillStyle = '#fff'
    c2d.fillText(t, W / 2, H / 2 + 1)
    c2d.restore()
  }

  function draw() {
    if (!terrain && mapReady) terrain = buildMapTerrain()
    else if (!terrain && PARK && (mapFailed || !MAP_NAME)) terrain = buildParkTerrain(layout, img, W, H)
    else if (!terrain && img.tiles) buildTerrain()
    if (terrain) c2d.drawImage(terrain, 0, 0)
    else drawLoadingField()

    if (PARK) drawPlots()
    if (S.phase === 'build') drawBuildHints()
    drawFrost() // 地面那一層要壓在人和塔底下，所以畫在排序之前

    // 所有站在地上的東西照「腳下的 y」由遠到近排，遮擋關係才會對
    const scene: { y: number; f: () => void }[] = []
    if (!mapReady) for (const d of layout.decor) scene.push({ y: d.y, f: () => drawDecor(d) })
    // 新畫風的城堡是一大塊方形、左邊一直延伸到城門口，英雄就站在那裡（2026-10-10 Chuck：城堡蓋到英雄）。
    // 城堡一律畫在最後面，站在城門前的英雄和走進城的怪都壓在它前面。
    scene.push({ y: PARK ? -1e9 : layout.castle.y, f: drawCastle })
    scene.push({ y: hero.y, f: () => hero.draw(c2d) })
    for (const t of S.towers) { const s = SLOTS[t.slot]; scene.push({ y: s.y, f: () => drawTower(t, s) }) }
    for (const t of S.towers) { const sd = t.soldier; if (sd && sd.hp > 0) scene.push({ y: sd.y, f: () => drawSoldier(sd) }) }
    for (const e of S.enemies) scene.push({ y: e.y, f: () => drawEnemy(e) })
    if (PET_ON && pet?.placed) scene.push({ y: pet.anim?.kind === 'swoop' ? 1e4 : pet.y, f: drawPet })
    if (PET_ON) drawPetSpots()
    scene.sort((a, b) => a.y - b.y)
    for (const o of scene) o.f()

    // 字牌一律畫在最上層，永遠不會被塔或樹蓋住；沒完全進場的怪不畫牌子
    layoutPlates()
    for (const e of [...S.enemies].filter((e) => e.entered).sort((a, b) => a.tier - b.tier)) {
      c2d.globalAlpha = e.dim ? 0.3 : 1
      drawPlate(e)
      c2d.globalAlpha = 1
    }

    if (petFx.length) drawPetFx()
    for (const s of S.shots) {
      c2d.strokeStyle = 'rgba(' + (s.color ?? '255,240,190') + ',' + s.life / 0.22 + ')'
      c2d.lineWidth = 3; c2d.lineCap = 'round'
      c2d.beginPath(); c2d.moveTo(s.x0, s.y0); c2d.lineTo(s.x1, s.y1); c2d.stroke()
    }
    for (const r of S.rings) {
      // 本來這裡寫死 0.42（當時只有一種圈圈），命長一點的圈圈會算出負的半徑，
      // canvas 直接丟例外，整個遊戲畫面就停在那裡。改成用它自己的 dur。
      const t = 1 - r.life / r.dur
      c2d.strokeStyle = r.color; c2d.globalAlpha = (1 - t) * 0.9; c2d.lineWidth = 4
      c2d.beginPath(); c2d.arc(r.x, r.y, r.r + (r.max - r.r) * t, 0, 7); c2d.stroke()
      c2d.globalAlpha = 1
    }
    drawSparks()
    hero.drawFx(c2d)
    if (PARK) drawGuideArrows()
    // 一次性的圖片特效。治療用的是素材包裡修士的 Heal_Effect，11 格。
    for (const f of S.fx) {
      const im = img[f.kind]
      if (!im?.complete) continue
      const frames = Math.max(1, Math.round(im.width / im.height))
      const k = Math.min(frames - 1, Math.floor((f.t / f.dur) * frames))
      const cell = im.width / frames
      c2d.drawImage(im, k * cell, 0, cell, im.height,
        f.x - f.size / 2, f.y - f.size / 2, f.size, f.size)
    }
    for (const p of S.pops) {
      c2d.globalAlpha = Math.min(1, p.life)
      c2d.font = 'bold 17px system-ui, sans-serif'; c2d.textBaseline = 'alphabetic'
      c2d.lineWidth = 3.5; c2d.strokeStyle = 'rgba(0,0,0,.6)'
      // 圖示還沒載好就只寫字——畫沒載好的圖會丟例外，那會把整個迴圈打斷。
      const im = p.icon ? popIcon(p.icon) : null
      const SZ = 20
      if (im && p.text) {
        c2d.textAlign = 'left'
        const left = p.x - (SZ + 3 + c2d.measureText(p.text).width) / 2
        c2d.drawImage(im, left, p.y - SZ + 3, SZ, SZ)
        c2d.strokeText(p.text, left + SZ + 3, p.y)
        c2d.fillStyle = p.color; c2d.fillText(p.text, left + SZ + 3, p.y)
      } else if (im) {
        c2d.drawImage(im, p.x - SZ / 2, p.y - SZ, SZ, SZ)
      } else {
        c2d.textAlign = 'center'
        c2d.strokeText(p.text, p.x, p.y)
        c2d.fillStyle = p.color; c2d.fillText(p.text, p.x, p.y)
      }
      c2d.globalAlpha = 1
    }
  }

  /** 樂園畫風：每個空塔位一直都看得到一塊石板空地（Kingdom Rush 的塔位） */
  function drawPlots() {
    const im = img['p-plot']
    if (!im?.complete) return
    const w = 74, h = (im.height / im.width) * w
    SLOTS.forEach((s, i) => {
      if (S.towers.some((t) => t.slot === i)) return
      c2d.drawImage(im, s.x - w / 2, s.y + 6 - h * 0.78, w, h)
    })
  }

  function drawBuildHints() {
    if (PARK) {
      // 空塔位一圈金光在呼吸，提醒「這裡可以點」；選中的塔才畫射程
      const k = 0.5 + 0.5 * Math.sin(S.t * 4)
      SLOTS.forEach((s, i) => {
        if (S.towers.some((t) => t.slot === i)) return
        c2d.strokeStyle = `rgba(255,214,90,${0.35 + 0.4 * k})`; c2d.lineWidth = 3
        c2d.beginPath(); c2d.ellipse(s.x, s.y - 4, 34 + 3 * k, 15 + 1.5 * k, 0, 0, 7); c2d.stroke()
      })
      // 圓盤上選了一種塔、還沒確認：在塔位上先畫一座半透明的虛影
      if (ringSlot !== null && ringPick && ringPick !== 'sell' && ringPick !== 'upgrade') {
        const s = SLOTS[ringSlot]
        const im = towerPic(ringPick, 1)
        if (im) {
          const h = ringPick === 'barracks' ? 84 : 116
          const w = (im.width / im.height) * h
          c2d.save(); c2d.globalAlpha = 0.55 + 0.15 * Math.sin(S.t * 6)
          c2d.drawImage(im, s.x - w / 2, s.y + 12 - h, w, h)
          c2d.restore()
        }
      }
      if (S.selected !== null) {
        const s = SLOTS[S.selected]
        const t = S.towers.find((x) => x.slot === S.selected)
        const spec = TOWERS[t ? t.kind : ringPick && TOWERS[ringPick] ? ringPick : 'archery']
        // 升級鈕按下去（還沒確認）時，畫升級之後的射程
        const range = t ? towerRange(t) + (ringPick === 'upgrade' && t.level < 3 ? UPGRADE.range[t.level] - UPGRADE.range[t.level - 1] : 0) : spec.range
        if (spec.range) {
          c2d.save()
          c2d.fillStyle = 'rgba(255,240,180,.14)'; c2d.strokeStyle = 'rgba(255,224,138,.9)'; c2d.lineWidth = 2.5
          c2d.setLineDash([8, 6])
          c2d.beginPath(); c2d.arc(s.x, s.y - 20, range, 0, 7); c2d.fill(); c2d.stroke()
          c2d.restore()
        }
      }
      c2d.save()
      c2d.setLineDash([4, 6]); c2d.strokeStyle = 'rgba(159,208,255,.5)'; c2d.lineWidth = 2
      c2d.beginPath(); c2d.arc(GATE.x, GATE.y, HERO.reach, 0, 7); c2d.stroke()
      c2d.restore()
      return
    }
    SLOTS.forEach((s, i) => {
      if (S.towers.some((t) => t.slot === i)) return
      const spec = TOWERS[S.picked]
      if (spec.range) {
        c2d.save()
        c2d.setLineDash([6, 8]); c2d.strokeStyle = 'rgba(255,255,255,.22)'; c2d.lineWidth = 2
        c2d.beginPath(); c2d.arc(s.x, s.y - 20, spec.range, 0, 7); c2d.stroke()
        c2d.restore()
      }
      c2d.fillStyle = 'rgba(255,255,255,.26)'
      c2d.beginPath(); c2d.arc(s.x, s.y - 12, 20, 0, 7); c2d.fill()
      c2d.fillStyle = 'rgba(255,255,255,.85)'
      c2d.font = 'bold 26px sans-serif'; c2d.textAlign = 'center'; c2d.textBaseline = 'middle'
      c2d.fillText('+', s.x, s.y - 11)
    })
    for (const t of S.towers) {
      const spec = TOWERS[t.kind]
      if (!spec.range) continue
      const s = SLOTS[t.slot]
      const on = S.selected === t.slot
      c2d.strokeStyle = on ? 'rgba(255,224,138,.95)' : 'rgba(255,224,138,.4)'
      c2d.lineWidth = on ? 3 : 1.5
      c2d.beginPath(); c2d.arc(s.x, s.y - 20, towerRange(t), 0, 7); c2d.stroke()
      c2d.fillStyle = on ? 'rgba(255,224,138,.12)' : 'rgba(255,224,138,.05)'
      c2d.fill()
    }
    // 英雄守的那一圈，讓人知道城堡門口有人顧，箭塔可以蓋前面一點
    c2d.save()
    c2d.setLineDash([4, 6]); c2d.strokeStyle = 'rgba(159,208,255,.55)'; c2d.lineWidth = 2
    c2d.beginPath(); c2d.arc(GATE.x, GATE.y, HERO.reach, 0, 7); c2d.stroke()
    c2d.fillStyle = 'rgba(159,208,255,.06)'; c2d.fill()
    c2d.restore()
  }

  function drawDecor(d: { k: string; x: number; y: number }) {
    if (PARK) {
      const m = DECOR[d.k]
      const im = m && img[m.k]
      if (!im?.complete) return
      const w = (im.width / im.height) * m.h
      shadow(d.x, d.y - 3, w * 0.36)
      c2d.drawImage(im, d.x - w / 2, d.y - m.h + 4, w, m.h)
      return
    }
    const im = skinned(d.k)
    if (!im?.complete) return
    shadow(d.x, d.y - 3, im.width * 0.3)
    c2d.drawImage(im, d.x - im.width / 2, d.y - im.height, im.width, im.height)
  }

  /**
   * 拿這個陣營顏色的圖。素材包每一棟建築和每一個兵都有五色，
   * 藍色是預設所以鍵名不帶後綴。沒有那一色就退回藍色，畫面不會空掉。
   */
  function art(key: string): HTMLImageElement | undefined {
    if (LEGION_KEYS.includes(key)) {
      const im = img[legion.prefix + key]
      if (legion.prefix && im) return im
    }
    return img[key + ctx.color] ?? img[key]
  }

  function drawCastle() {
    if (PARK) {
      // 城堡圖底下自帶一圈草地圓盤，圓盤的中心大約在圖高 85% 的地方，對到原本城堡的腳
      const im = pimg('p-castle')
      if (!im?.complete) return
      const w = 190, h = (im.height / im.width) * w
      c2d.drawImage(im, layout.castle.x - w / 2 + 12, layout.castle.y + 26 - h, w, h)
      return
    }
    const im = art(CASTLE_KEY) ?? art('castle')
    if (!im?.complete) return
    shadow(layout.castle.x, layout.castle.y - 6, 62)
    // 城堡原圖縮一半是 160×128，一直是畫成 150×120；神殿用同一個倍率，高度照它自己的
    const w = im.width * 0.9375, h = im.height * 0.9375
    c2d.drawImage(im, layout.castle.x - w / 2, layout.castle.y - h, w, h)
  }

  /**
   * 換色過的圖（新塔、新怪的暫代，見 TOWER_TINT 與 data/enemies.ts 的 tint）。
   * 每張圖每個顏色只做一次，存起來重複用。
   */
  const tintCache = new Map<string, HTMLCanvasElement>()
  function tinted(im: HTMLImageElement | undefined, color: string): HTMLCanvasElement | undefined {
    if (!im?.complete || !im.naturalWidth) return undefined
    const key = im.src + '|' + color
    let c = tintCache.get(key)
    if (!c) {
      c = document.createElement('canvas')
      c.width = im.naturalWidth; c.height = im.naturalHeight
      const g = c.getContext('2d')!
      g.drawImage(im, 0, 0)
      g.globalCompositeOperation = 'source-atop'
      g.globalAlpha = 0.5
      g.fillStyle = color
      g.fillRect(0, 0, c.width, c.height)
      tintCache.set(key, c)
    }
    return c
  }

  /**
   * 塔的圖：每種塔每一級一張（pv-<種類>-<級>）。箭塔、軍營的第 1 級是原本那張；
   * 穿別的軍團時箭塔一律用那個軍團的塔（軍團沒有升級圖，靠頭上的星星看級數）。
   * 新圖還沒到之前，新塔先拿箭塔換色墊著。
   */
  function towerPic(kind: string, lv = 1): HTMLImageElement | HTMLCanvasElement | undefined {
    const ok = (im?: HTMLImageElement) => (im?.complete && im.naturalWidth ? im : undefined)
    if (kind === 'archery' && legion.id) return ok(img[LG_TOWER])
    const up = ok(img[`pv-${kind}-${lv}`])
    if (up) return up
    if (kind === 'archery' || kind === 'barracks') return ok(img[`p-${kind}`])
    return tinted(img['p-archery'], TOWER_TINT[kind] ?? '#888')
  }

  /** 畫布上寫一個 emoji（暫代圖示），有白邊比較看得清楚 */
  function emoji(ch: string, x: number, y: number, size: number) {
    c2d.font = `${size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`
    c2d.textAlign = 'center'; c2d.textBaseline = 'middle'
    c2d.fillText(ch, x, y)
  }

  function drawTower(t: Tower, s: Point) {
    if (PARK) {
      const im = towerPic(t.kind, t.level)
      if (!im) return
      // 塔自帶一小圈草地，腳對到塔位；升級之後大一點點
      const h = (t.kind === 'barracks' ? 84 : 116) * (1 + 0.06 * (t.level - 1))
      const w = (im.width / im.height) * h
      c2d.drawImage(im, s.x - w / 2, s.y + 12 - h, w, h)
      // 正式圖還沒到、還在用換色暫代的時候，才在塔身上畫小圖示說明是哪一種
      const badge = TOWERS[t.kind].badge
      if (badge && im instanceof HTMLCanvasElement) emoji(badge, s.x, s.y + 12 - h * 0.62, 22)
      if (t.level > 1) {
        // 頭上幾顆星＝升了幾級
        c2d.font = 'bold 16px system-ui, sans-serif'; c2d.textAlign = 'center'; c2d.textBaseline = 'alphabetic'
        const txt = '★'.repeat(t.level - 1)
        c2d.lineWidth = 3; c2d.strokeStyle = 'rgba(80,40,10,.8)'; c2d.strokeText(txt, s.x, s.y + 8 - h)
        c2d.fillStyle = '#ffd24a'; c2d.fillText(txt, s.x, s.y + 8 - h)
      }
      return
    }
    const im = art(t.kind)
    if (!im?.complete) return
    shadow(s.x, s.y - 4, 34)
    c2d.drawImage(im, s.x - 39, s.y - 102, 78, 104)
  }

  let petHolding: Enemy | null = null
  /** 寵物動作與特效往前走（遊戲時間） */
  function petStep(dt: number) {
    for (let i = petFx.length - 1; i >= 0; i--) {
      const f = petFx[i]
      f.life -= dt; f.x += f.vx * dt; f.y += f.vy * dt
      if (f.kind === 'flame') { f.vx *= 0.96; f.vy = f.vy * 0.96 - 30 * dt; f.r += 40 * dt }
      else if (f.kind === 'feather') { f.vx *= 0.96; f.vy = f.vy * 0.9 + 60 * dt }
      else if (f.kind === 'dirt' || f.kind === 'gem' || f.kind === 'drop') f.vy += 520 * dt
      else if (f.kind === 'leaf') { f.r += dt * 6; f.vx *= 0.97; f.vy = f.vy * 0.97 + 20 * dt }
      else if (f.kind === 'note') { f.vy -= 10 * dt; f.vx = Math.sin(f.life * 8) * 30 }
      if (f.life <= 0) petFx.splice(i, 1)
    }
    if (!pet) return
    // 小狗：開戰後沿著自己那條路，跑去擋最前面那隻；備戰時回原位
    const g = pet.guard
    if (pet.spec.ability === 'chase' && g && g.hp > 0 && pet.placed) {
      const minD = (() => { for (let d = 0; d < PATH_LEN[g.path]; d += 8) if (pointAt(PATHS[g.path], d).x > ENTER_X + 30) return d; return 0 })()
      const front = S.phase === 'battle'
        ? S.enemies.filter((e) => e.path === g.path && e.entered && e.kind !== 'bat').sort((p, q) => q.dist - p.dist)[0]
        : null
      const want = Math.min(PATH_LEN[g.path] - 50, Math.max(minD, front ? front.dist + 20 : pet.homeDist))
      const step = lv(pet.spec.run) * dt
      if (Math.abs(want - g.dist) > 2 && petHolding === null) {
        g.dist += Math.sign(want - g.dist) * Math.min(step, Math.abs(want - g.dist))
        const q = pointAt(PATHS[g.path], g.dist)
        pet.face = q.x > g.x
        g.x = q.x; g.y = q.y; pet.x = q.x; pet.y = q.y
        pet.moveT = 0.15
      }
    }
    // 黑熊擋住怪的時候，一下一下揮掌（只是演出，熊的本事是拖慢）
    if (pet.swipeCd > 0) pet.swipeCd -= dt
    if (pet.moveT > 0) pet.moveT -= dt
    const held = petHolding
    if (held && pet.guard && pet.guard.hp > 0 && pet.swipeCd <= 0) {
      pet.swipeCd = 0.85
      pet.anim = { kind: 'swipe', t: 0, dur: 0.4, tx: held.x, ty: held.y - 26, hit: false }
    }
    const a = pet.anim
    if (!a) return
    a.t += dt
    const p = a.t / a.dur
    if (a.kind === 'swoop' && !a.hit && p >= 0.26 && a.fx === 'claw') {
      // 石虎、小貓撲到了：爪痕、火花、輕震
      a.hit = true
      sparkAt(a.tx, a.ty, 10, '255,220,150', 280)
      petFx.push({ kind: 'claw', x: a.tx, y: a.ty, vx: 0, vy: 0, life: 0.35, dur: 0.35, r: a.tx > pet.x ? 1 : -1 })
      S.rings.push({ x: a.tx, y: a.ty, r: 8, max: 60, life: 0.4, dur: 0.4, color: '#ffd27a' })
      shakeCam(4, 0.14)
      ctx.audio.play('enemy-hit')
    }
    if (a.kind === 'swoop' && !a.hit && p >= 0.26) {
      a.hit = true
      // 啄到了：藍色火花、羽毛、一圈衝擊、畫面輕震
      sparkAt(a.tx, a.ty, 10, '140,200,255', 300)
      for (let k = 0; k < 12; k++) {
        const ang = Math.random() * 6.28
        petFx.push({ kind: 'feather', x: a.tx, y: a.ty, vx: Math.cos(ang) * 130, vy: Math.sin(ang) * 100 - 50, life: 1, dur: 1, r: Math.random() * 6.28 })
      }
      S.rings.push({ x: a.tx, y: a.ty, r: 8, max: 70, life: 0.45, dur: 0.45, color: '#9fd0ff' })
      shakeCam(4, 0.14)
      ctx.audio.play('enemy-hit')
    }
    if (a.kind === 'breath' && p < 0.55) {
      // 嘴巴往目標噴火球，一路變大變淡
      const mx = pet.x + (a.tx > pet.x ? 16 : -16), my = pet.y - 44
      const dx = a.tx - mx, dy = a.ty - my, d = Math.hypot(dx, dy) || 1
      for (let k = 0; k < 5; k++) {
        const sp = 330 + Math.random() * 140, j = (Math.random() - 0.5) * 0.4
        const cx = dx / d, cy = dy / d
        petFx.push({ kind: 'flame', x: mx, y: my, vx: (cx - cy * j) * sp, vy: (cy + cx * j) * sp, life: d / sp + 0.18, dur: d / sp + 0.18, r: 9 + Math.random() * 6 })
      }
    }
    if (a.kind === 'breath' && !a.hit && p >= 0.3) {
      a.hit = true
      sparkAt(a.tx, a.ty, 16, '255,150,60', 320)
      S.rings.push({ x: a.tx, y: a.ty + 6, r: 10, max: 64, life: 0.4, dur: 0.4, color: '#ff9a4a' })
      shakeCam(3, 0.12)
      ctx.audio.play('explosion')
    }
    if (a.kind === 'throw' && !a.hit && p >= 0.45) {
      a.hit = true
      if (a.fx === 'drop') {
        // 水獺：潑到的水花
        for (let k = 0; k < 12; k++) petFx.push({ kind: 'drop', x: a.tx, y: a.ty, vx: (Math.random() - 0.5) * 220, vy: -120 - Math.random() * 160, life: 0.6, dur: 0.6, r: 2.5 + Math.random() * 2.5 })
        S.rings.push({ x: a.tx, y: a.ty + 20, r: 8, max: 46, life: 0.5, dur: 0.5, color: '#8fd8ff' })
      } else {
        // 獼猴：果子砸到、果汁噴開
        sparkAt(a.tx, a.ty, 12, '255,190,80', 280)
        for (let k = 0; k < 6; k++) petFx.push({ kind: 'drop', x: a.tx, y: a.ty, vx: (Math.random() - 0.5) * 200, vy: -100 - Math.random() * 120, life: 0.5, dur: 0.5, r: 3, x1: 1 })
      }
      shakeCam(3, 0.1)
      ctx.audio.play('enemy-hit')
    }
    if (a.kind === 'throw' && a.fx === 'drop' && p < 0.45 && Math.random() < 0.8) {
      // 水獺潑出去的那一道水
      const k = p / 0.45
      petFx.push({ kind: 'drop', x: pet.x + (a.tx - pet.x) * k, y: pet.y - 40 + (a.ty - pet.y + 40) * k - Math.sin(k * Math.PI) * 40, vx: 0, vy: 0, life: 0.25, dur: 0.25, r: 4 })
    }
    if (a.kind === 'cast' && !a.hit && a.fx === 'leaf') {
      a.hit = true
      for (let k = 0; k < 10; k++) {
        const ang = (k / 10) * 6.28
        petFx.push({ kind: 'leaf', x: a.tx + Math.cos(ang) * 26, y: a.ty + Math.sin(ang) * 14, vx: -Math.sin(ang) * 80, vy: Math.cos(ang) * 40, life: 1.1, dur: 1.1, r: ang })
      }
      S.pops.push({ x: a.tx + 18, y: a.ty - 24, text: '?', color: '#fff', life: 1 })
    }
    if (a.kind === 'cast' && !a.hit && a.fx === 'note') {
      a.hit = true
      for (let k = 0; k < 4; k++) petFx.push({ kind: 'note', x: pet.x + (k - 1.5) * 12, y: pet.y - 60, vx: 0, vy: -50 - k * 10, life: 1.2, dur: 1.2, r: 0 })
    }
    if (a.kind === 'swipe' && !a.hit && p >= 0.4) {
      a.hit = true
      if (held) { held.shake = 0.2; held.hitF = 0.06 }
      sparkAt(a.tx, a.ty, 5, '255,240,210', 200)
      petFx.push({ kind: 'claw', x: a.tx, y: a.ty, vx: 0, vy: 0, life: 0.3, dur: 0.3, r: a.tx > pet.x ? 1 : -1 })
    }
    if (a.kind === 'dig' && p < 0.75 && Math.random() < 0.6) {
      petFx.push({ kind: 'dirt', x: pet.x + (Math.random() - 0.5) * 20, y: pet.y - 4, vx: (Math.random() - 0.5) * 160, vy: -160 - Math.random() * 120, life: 0.6, dur: 0.6, r: 2 + Math.random() * 3 })
    }
    if (a.kind === 'dig' && !a.hit && p >= 0.6) {
      a.hit = true
      for (let k = 0; k < 5; k++)
        petFx.push({ kind: 'gem', x: pet.x, y: pet.y - 10, vx: (k - 2) * 45, vy: -260 - Math.random() * 60, life: 0.9, dur: 0.9, r: 7 })
      S.rings.push({ x: pet.x, y: pet.y - 10, r: 8, max: 40, life: 0.4, dur: 0.4, color: '#8fd8ff' })
    }
    if (a.t >= a.dur) pet.anim = null
  }
  /** 寵物在哪、擺什麼姿勢、面向哪邊（藍鵲俯衝時會離開原位） */
  function petPose(): { x: number; y: number; pose: string; flip: boolean; lift: number } {
    const P = pet!
    const sp = P.spec
    if (P.guard && P.guard.hp <= 0) return { x: P.x, y: P.y, pose: 'sleep', flip: false, lift: 0 }
    const a = P.anim
    if (a) {
      const p = a.t / a.dur, flip = a.tx > P.x // 原圖大多面向左
      if (a.kind === 'swoop') {
        const ease = (k: number) => k * k * (3 - 2 * k)
        // 會飛的（藍鵲、鼯鼠）飛高高；石虎、小貓用跳的，弧度低一點、回來用走的
        const fly = sp.role === 'air'
        const up = fly ? 40 : 26, hold = fly ? 20 : 6
        if (p < 0.26) { const k = ease(p / 0.26); return { x: P.x + (a.tx - P.x) * k, y: P.y + (a.ty + 26 - P.y) * k, pose: 'slide', flip, lift: hold + 6 + Math.sin(k * Math.PI) * up } }
        if (p < 0.42) return { x: a.tx, y: a.ty + 26, pose: fly ? 'jump' : 'angry', flip, lift: hold }
        const k = ease((p - 0.42) / 0.58)
        const back = fly ? (Math.floor(a.t * 12) % 2 ? 'jump' : 'land') : (Math.floor(a.t * 10) % 2 ? 'walk1' : 'walk2')
        return { x: a.tx + (P.x - a.tx) * k, y: a.ty + 26 + (P.y - a.ty - 26) * k, pose: back, flip: !flip, lift: hold * (1 - k) + Math.sin(k * Math.PI) * (fly ? 46 : 12) }
      }
      if (a.kind === 'throw') return { x: P.x, y: P.y, pose: p < 0.3 ? 'jump' : 'cheer', flip, lift: p < 0.3 ? 6 : 0 }
      if (a.kind === 'breath') return { x: P.x - (flip ? 1 : -1) * (p < 0.5 ? 4 : 0), y: P.y, pose: 'angry', flip, lift: 0 }
      if (a.kind === 'swipe') return { x: P.x + (flip ? 1 : -1) * (p < 0.4 ? 0 : 8), y: P.y, pose: p < 0.4 ? 'jump' : 'angry', flip, lift: 0 }
      if (a.kind === 'dig') return { x: P.x, y: P.y, pose: 'dig', flip: false, lift: 0 }
      if (a.kind === 'cast') return { x: P.x, y: P.y, pose: 'jump', flip, lift: Math.sin(p * Math.PI) * 14 }
    }
    if (P.guard && petHolding) return { x: P.x, y: P.y, pose: 'angry', flip: petHolding.x > P.x, lift: 0 }
    if (P.moveT > 0) return { x: P.x, y: P.y, pose: Math.floor(S.t * 10) % 2 ? 'walk1' : 'walk2', flip: P.face, lift: 0 }
    const idle = sp.role === 'air' ? 'perch' : 'idle'
    return { x: P.x, y: P.y, pose: P.act > 0 ? 'cheer' : idle, flip: false, lift: 0 }
  }
  /** 寵物：寵物島的圖，出手時換動作。射程只在備戰時畫，跟塔一樣 */
  function drawPet() {
    if (!pet) return
    const sp = pet.spec
    const pp = petPose()
    const down = !!pet.guard && pet.guard.hp <= 0
    const im = petIm(pp.pose) ?? petIm('idle')
    if (S.phase === 'build' && petRange()) {
      c2d.setLineDash([6, 6]); c2d.strokeStyle = 'rgba(255,255,255,.6)'; c2d.lineWidth = 2
      c2d.beginPath(); c2d.arc(pet.x, pet.y - 30, petRange(), 0, 7); c2d.stroke(); c2d.setLineDash([])
    }
    if (pet.bless > 0 || (sp.ability === 'bless' && pet.energy >= blessNeed())) {
      c2d.globalAlpha = 0.35 + 0.2 * Math.sin(S.t * 5)
      c2d.fillStyle = '#ffc6f2'; c2d.beginPath(); c2d.ellipse(pet.x, pet.y - 22, 34, 34, 0, 0, 7); c2d.fill()
      c2d.globalAlpha = 1
    }
    // 飛起來時影子留在地上、變小
    shadow(pp.x, pp.y + 2, Math.max(8, 18 - pp.lift * 0.15))
    if (pp.pose === 'slide') {
      // 俯衝的速度線
      c2d.strokeStyle = 'rgba(160,210,255,.7)'; c2d.lineWidth = 3; c2d.lineCap = 'round'
      const bx = pet.x - pp.x, by = pet.y - pp.y, bd = Math.hypot(bx, by) || 1
      for (let k = -1; k <= 1; k++) {
        const ox = (-by / bd) * k * 9, oy = (bx / bd) * k * 9
        c2d.beginPath(); c2d.moveTo(pp.x + ox, pp.y - pp.lift - 24 + oy); c2d.lineTo(pp.x + ox + (bx / bd) * 34, pp.y - pp.lift - 24 + oy + (by / bd) * 34); c2d.stroke()
      }
    }
    const h = (pet.species === 'lumi' || !ctx.petArt ? 50 : 54 + pet.lv * 8) * (pp.lift > 10 ? 1.15 : 1)
    const bob = pet.anim ? 0 : pet.act > 0 ? -Math.abs(Math.sin(pet.act * 10)) * 6 : Math.sin(S.t * 2.4 + pet.x) * 1.2
    if (im) {
      const w = (im.naturalWidth / im.naturalHeight) * h
      c2d.save()
      c2d.globalAlpha = down ? 0.55 : 1
      c2d.translate(pp.x, pp.y - pp.lift + 4 + bob)
      if (pp.flip) c2d.scale(-1, 1)
      c2d.drawImage(im, -w / 2, -h, w, h)
      c2d.restore()
    } else emoji('🐾', pp.x, pp.y - pp.lift - 20, 30)
    if (pet.guard) bar(pet.x - 18, pet.y - h - 6, 36, 5, Math.max(0, pet.guard.hp) / pet.guard.maxHp, '#6fbf4a')
  }
  /** 寵物特效畫在最上層 */
  function drawPetFx() {
    for (const f of petFx) {
      const t = f.life / f.dur
      if (f.kind === 'flame') {
        const g = c2d.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r)
        g.addColorStop(0, `rgba(255,245,170,${0.95 * t})`); g.addColorStop(0.5, `rgba(255,150,50,${0.8 * t})`); g.addColorStop(1, 'rgba(230,60,20,0)')
        c2d.fillStyle = g; c2d.beginPath(); c2d.arc(f.x, f.y, f.r, 0, 7); c2d.fill()
      } else if (f.kind === 'feather') {
        c2d.save(); c2d.translate(f.x, f.y); c2d.rotate(f.r + (1 - t) * 4); c2d.globalAlpha = t
        c2d.fillStyle = '#3d6fd6'; c2d.beginPath(); c2d.ellipse(0, 0, 7, 2.6, 0, 0, 7); c2d.fill()
        c2d.fillStyle = '#e9f2ff'; c2d.beginPath(); c2d.ellipse(4, 0, 3, 1.6, 0, 0, 7); c2d.fill()
        c2d.restore()
      } else if (f.kind === 'dirt') {
        c2d.fillStyle = `rgba(120,80,40,${t})`; c2d.beginPath(); c2d.arc(f.x, f.y, f.r, 0, 7); c2d.fill()
      } else if (f.kind === 'gem') {
        c2d.save(); c2d.globalAlpha = Math.min(1, t * 2); c2d.translate(f.x, f.y)
        c2d.fillStyle = '#8fe0ff'; c2d.strokeStyle = '#ffffff'; c2d.lineWidth = 1.5
        c2d.beginPath(); c2d.moveTo(0, -f.r); c2d.lineTo(f.r * 0.7, 0); c2d.lineTo(0, f.r); c2d.lineTo(-f.r * 0.7, 0); c2d.closePath(); c2d.fill(); c2d.stroke()
        c2d.restore()
      } else if (f.kind === 'fruit') {
        // 獼猴丟的果子：拋物線飛過去
        const k = 1 - t, x = f.x + (f.x1! - f.x) * k, y = f.y + (f.y1! - f.y) * k - Math.sin(k * Math.PI) * 60
        c2d.fillStyle = '#ff9a3c'; c2d.beginPath(); c2d.arc(x, y, f.r, 0, 7); c2d.fill()
        c2d.fillStyle = '#5fae3c'; c2d.beginPath(); c2d.ellipse(x + 3, y - f.r, 4, 2, 0.5, 0, 7); c2d.fill()
      } else if (f.kind === 'drop') {
        c2d.fillStyle = f.x1 ? `rgba(255,190,90,${t})` : `rgba(120,200,255,${t})`
        c2d.beginPath(); c2d.arc(f.x, f.y, f.r, 0, 7); c2d.fill()
      } else if (f.kind === 'leaf') {
        c2d.save(); c2d.translate(f.x, f.y); c2d.rotate(f.r); c2d.globalAlpha = Math.min(1, t * 1.5)
        c2d.fillStyle = '#c48a3a'; c2d.beginPath(); c2d.ellipse(0, 0, 7, 3.5, 0, 0, 7); c2d.fill()
        c2d.strokeStyle = '#7a5020'; c2d.lineWidth = 1; c2d.beginPath(); c2d.moveTo(-6, 0); c2d.lineTo(6, 0); c2d.stroke()
        c2d.restore()
      } else if (f.kind === 'note') {
        c2d.globalAlpha = Math.min(1, t * 1.5); c2d.fillStyle = '#d9c4ff'; c2d.font = 'bold 20px sans-serif'; c2d.textAlign = 'center'
        c2d.fillText('♪', f.x, f.y); c2d.globalAlpha = 1
      } else if (f.kind === 'claw') {
        c2d.strokeStyle = `rgba(255,255,255,${t})`; c2d.lineWidth = 3.5; c2d.lineCap = 'round'
        for (let k = -1; k <= 1; k++) {
          c2d.beginPath(); c2d.moveTo(f.x - 14 * f.r + k * 8, f.y - 16); c2d.lineTo(f.x + 10 * f.r + k * 8, f.y + 14); c2d.stroke()
        }
      } else if (f.kind === 'rainbow') {
        const x1 = f.x1!, y1 = f.y1!, mx = (f.x + x1) / 2, my = Math.min(f.y, y1) - 70
        const cols = ['#ff7a7a', '#ffc46b', '#fff27a', '#8ee68b', '#7fc8ff', '#b99cff']
        c2d.lineCap = 'round'; c2d.lineWidth = 4
        cols.forEach((col, k) => {
          c2d.strokeStyle = col; c2d.globalAlpha = Math.min(1, t * 1.5)
          c2d.beginPath(); c2d.moveTo(f.x, f.y + k * 3); c2d.quadraticCurveTo(mx, my + k * 3, x1, y1 + k * 3); c2d.stroke()
        })
        c2d.globalAlpha = 1
      }
    }
  }
  /** 派寵物的時候，把能擺的地方標出來（擺在路上的標路，擺路旁的標空地） */
  let petSpots: { x: number; y: number }[] | null = null
  function drawPetSpots() {
    if (!placing || !pet || S.phase !== 'build') return
    const a = 0.45 + 0.35 * Math.abs(Math.sin(S.t * 3))
    if (pet.spec.home === 'castle') return
    if (pet.spec.home === 'path') {
      c2d.save(); c2d.globalAlpha = a; c2d.strokeStyle = '#8dff6a'; c2d.lineWidth = 10; c2d.lineCap = 'round'; c2d.setLineDash([2, 18])
      PATHS.forEach((pts) => {
        c2d.beginPath()
        let first = true
        for (let d = 0; d < PATH_LEN[PATHS.indexOf(pts)]; d += 8) {
          const q = pointAt(pts, d)
          if (q.x < ENTER_X + 30) continue
          if (first) { c2d.moveTo(q.x, q.y); first = false } else c2d.lineTo(q.x, q.y)
        }
        c2d.stroke()
      })
      c2d.restore()
      return
    }
    if (!petSpots) {
      petSpots = []
      for (let x = 40; x < W - 30; x += 36) for (let y = 80; y < H - 20; y += 36) {
        if (nearestOnPath(x, y).d < 40) continue
        if (SLOTS.some((q) => Math.hypot(q.x - x, q.y - 16 - y) < 46)) continue
        petSpots.push({ x, y })
      }
    }
    c2d.save()
    for (const q of petSpots) {
      c2d.globalAlpha = a
      c2d.fillStyle = 'rgba(141,255,106,.55)'; c2d.beginPath(); c2d.ellipse(q.x, q.y, 9, 5, 0, 0, 7); c2d.fill()
    }
    c2d.restore()
  }

  function drawSoldier(sd: Soldier) {
    if (PARK) {
      const lg = LG_SOLDIER ? img[LG_SOLDIER] : undefined
      const sp = lg ? { k: LG_SOLDIER, frames: 6, anchor: unitAnchor(LG_SOLDIER) } : SPRITES.soldier
      const im = img[sp.k]
      if (im?.complete) {
        shadow(sd.x, sd.y + 2, 16)
        // 有怪貼著就揮劍（第 4、5、6 格輪流），沒有就站崗呼吸。士兵面向左邊——怪從左邊來
        const fighting = S.enemies.some((e) => e.blocked && Math.hypot(e.x - sd.x, e.y - sd.y) < 46)
        const f = fighting ? 3 + (Math.floor(S.t * 6) % 3) : 0
        const bob = fighting ? 0 : Math.sin(S.t * 3 + sd.x) * 0.8
        drawFrame(c2d, im, sp.frames, sp.anchor, f, sd.x, sd.y + 4 + bob, 58, true)
      }
      bar(sd.x - 17, sd.y - 58, 34, 5, sd.hp / sd.maxHp, '#6fbf4a')
      return
    }
    const w = art('warrior')
    if (w?.complete) {
      shadow(sd.x, sd.y + 2, 20)
      c2d.drawImage(w, sd.x - 42, sd.y - 63, 84, 84)
    }
    bar(sd.x - 19, sd.y - 48, 38, 5, sd.hp / sd.maxHp, '#6fbf4a')
  }

  /**
   * 結霜的視覺。道具的問題不是效果不夠強，是**看不出來它在生效**，
   * 所以這裡分三層：整片地面偏藍、每隻怪身上一層霜、頭上一片雪花。
   */
  function drawFrost() {
    if (!S.buffs.some((b) => b.id === 'slow-30')) return
    const y0 = layout.land.r0 * 64, y1 = layout.land.r1 * 64 + 64
    c2d.save()
    // 淡淡的藍在綠色草地上幾乎看不出來，小朋友要一眼看得出「地上結霜了」，
    // 所以這裡刻意上得比較重。
    c2d.globalAlpha = 0.3
    c2d.fillStyle = '#9fd0ff'
    c2d.fillRect(0, y0, W, y1 - y0)
    c2d.globalAlpha = 0.8
    c2d.strokeStyle = '#eaf7ff'; c2d.lineWidth = 2.5
    // 沿著上下緣畫一排冰稜，一眼看得出這一片是結霜的範圍
    for (let x = 8; x < W; x += 34) {
      c2d.beginPath(); c2d.moveTo(x, y0); c2d.lineTo(x + 8, y0 + 11); c2d.lineTo(x + 16, y0); c2d.stroke()
      c2d.beginPath(); c2d.moveTo(x, y1); c2d.lineTo(x + 8, y1 - 11); c2d.lineTo(x + 16, y1); c2d.stroke()
    }
    c2d.restore()
  }

  function drawEnemy(e: Enemy) {
    const im = img[e.art]
    const sc = (1 + (e.press > 0 ? Math.sin((e.press / PRESS) * Math.PI) * 0.18 : 0)) * e.scale
    // 被打退：退出去再滑回來（只動畫面）
    const kbk = e.kb ? Math.sin((e.kb / KB_DUR) * Math.PI * 0.5) : 0
    const sh = (e.shake > 0 ? Math.sin(e.shake * 70) * 4 : 0) + (e.kbx ?? 0) * kbk
    const kbY = (e.kby ?? 0) * kbk
    const white = e.hitF ? Math.min(1, e.hitF / 0.06) * 0.85 : 0
    shadow(e.x + sh, e.y + 1, 21 * e.scale)
    // 蝙蝠飛在半空中（影子留在地上），身體上下飄
    const fly = e.kind === 'bat' ? 22 + Math.sin(S.t * 6 + e.dist * 0.05) * 4 : 0
    c2d.save()
    c2d.translate(e.x + sh, e.y - fly + kbY); c2d.scale(sc, sc); c2d.translate(-(e.x + sh), -e.y)
    if (e.kind === 'ghost') c2d.globalAlpha = 0.82
    // 特殊怪有自己的動作條（pv-en-<種類>）；還沒到之前先拿哥布林換色墊著（data/enemies.ts 的 tint）
    const own = PARK && e.kind ? SPRITES['en-' + e.kind] : undefined
    const ownIm = own && img[own.k]?.complete && img[own.k].naturalWidth ? img[own.k] : undefined
    const sp = ownIm ? own : PARK ? (PSUF && img[SPRITES[e.art + PSUF]?.k] ? SPRITES[e.art + PSUF] : SPRITES[e.art]) : undefined
    const raw = sp && img[sp.k]
    const pim = raw && e.kind && !ownIm ? tinted(raw, ENEMIES[e.kind].tint) : raw
    if (e.boss && FOE_SPEC && foeReady()) {
      const ahead = pointAt(PATHS[e.path], e.dist + 6)
      const flip = ahead.x < e.x - 0.5
      // 被打中＝受傷那格，衝刺＝攻擊那兩格，平常兩格待機輪流（團戰的圖沒有走路格，用上下晃代替）
      const f = e.good > 0 || (e.shake > 0 && e.bad <= 0) ? 4 : e.charging > 0 ? 2 + (Math.floor(S.t * 6) % 2) : e.frame < 3.5 ? 0 : 1
      const bob = f < 2 ? Math.abs(Math.sin((e.frame / 7) * Math.PI * 2)) * 3 : 0
      drawFrame(c2d, foeIm!, FOE_SPEC.frames, FOE_SPEC.anchor, f, e.x + sh, e.y + 4 - bob, 60 * FOE_H, flip)
      if (white) { const a = c2d.globalAlpha; c2d.globalAlpha = a * white; drawFrame(c2d, whiteOf(foeIm!), FOE_SPEC.frames, FOE_SPEC.anchor, f, e.x + sh, e.y + 4 - bob, 60 * FOE_H, flip); c2d.globalAlpha = a }
    } else if (sp && pim && (pim instanceof HTMLCanvasElement || pim.complete)) {
      // 走路是第 2、1、3、1 格輪流；剛被打中（答對的那隻）換成縮一下的那格。
      // 面向看牠接下來往哪裡走：路往左彎的那一段要翻面。
      const ahead = pointAt(PATHS[e.path], e.dist + 6)
      const flip = ahead.x < e.x - 0.5
      const f = e.good > 0 || (e.shake > 0 && e.bad <= 0) ? 3 : [1, 0, 2, 0][Math.floor(e.frame / 1.75) % 4]
      drawFrame(c2d, pim, sp.frames, sp.anchor, f, e.x + sh, e.y + 4, 60, flip)
      if (white) { const a = c2d.globalAlpha; c2d.globalAlpha = a * white; drawFrame(c2d, whiteOf(pim), sp.frames, sp.anchor, f, e.x + sh, e.y + 4, 60, flip); c2d.globalAlpha = a }
    } else if (im?.complete) {
      // 圖框下緣有透明留白，腳大約在 73% 的位置，要往下挪才會真的踩在地上
      c2d.drawImage(im, (e.frame | 0) % 7 * 64, 0, 64, 64, e.x + sh - 42, e.y - 62, 84, 84)
    }
    if (e.bad > 0) {
      c2d.globalAlpha = Math.min(0.55, e.bad)
      c2d.fillStyle = '#d43c32'
      c2d.beginPath(); c2d.ellipse(e.x + sh, e.y - 20, 26, 28, 0, 0, 7); c2d.fill()
      c2d.globalAlpha = 1
    }
    if (S.buffs.some((b) => b.id === 'slow-30') || e.chill > 0) {
      c2d.globalAlpha = 0.38
      c2d.fillStyle = '#9fd0ff'
      c2d.beginPath(); c2d.ellipse(e.x + sh, e.y - 22, 24, 27, 0, 0, 7); c2d.fill()
      c2d.globalAlpha = 1
      const fi = popIcon('frost')
      if (fi) c2d.drawImage(fi, e.x + sh - 9, e.y - 65, 18, 18)
    }
    // 盾（盾牌兵、魔王冰盾）：身體前面一圈藍白色的護罩
    if (e.shield) {
      c2d.globalAlpha = 0.85
      c2d.strokeStyle = '#d8ecff'; c2d.lineWidth = 4
      c2d.beginPath(); c2d.ellipse(e.x + sh, e.y - 24, 30, 34, 0, 0, 7); c2d.stroke()
      c2d.globalAlpha = 1
    }
    c2d.globalAlpha = 1
    c2d.restore()
    // 團戰魔王比較高，走在最上面那條路時血條會跑出畫面，夾在畫面裡
    const top = Math.max(8, e.y - fly - (PARK ? 64 : 46) * e.scale * (e.boss && FOE_SPEC && foeReady() ? FOE_H : 1))
    bar(e.x + sh - 22 * e.scale, top, 44 * e.scale, 5, e.hp / e.maxHp, e.boss ? '#ff7a3c' : '#d4504a')
    // 還在用換色暫代的怪：頭上一個小 emoji 說明牠是哪一種；有盾再加一面盾
    if (e.kind && !ownIm) emoji(ENEMIES[e.kind].badge, e.x + sh - 30 * e.scale, top + 2, 18)
    if (e.shield && e.kind !== 'shield') emoji('🛡️', e.x + sh + 30 * e.scale, top + 2, 16)
    if (e.charging > 0) emoji('💨', e.x + sh - 40 * e.scale, e.y - 20, 22)
    if (e.blocked) {
      c2d.font = '15px sans-serif'; c2d.textAlign = 'center'; c2d.textBaseline = 'alphabetic'
      c2d.fillText('⚔️', e.x + 30, e.y - 30)
    }
  }

  /** 牌子＝怪的底座。整塊跟著怪走、整塊都可以點。 */
  function drawPlate(e: Enemy) {
    const py = plateY(e)
    const w = e.pw
    const sh = e.shake > 0 ? Math.sin(e.shake * 70) * 4 : 0
    const cx = e.px + sh
    const x = cx - w / 2

    if (Math.abs(e.px - e.x) > 5 || e.tier > 0) {
      c2d.strokeStyle = 'rgba(24,18,10,.5)'; c2d.lineWidth = 3
      c2d.beginPath(); c2d.moveTo(e.x + sh, e.y - 4); c2d.lineTo(cx, py + 6); c2d.stroke()
    }

    const sc = 1 + (e.press > 0 ? Math.sin((e.press / PRESS) * Math.PI) * 0.16 : 0)
    c2d.save()
    c2d.translate(cx, py + PLATE_H / 2); c2d.scale(sc, sc); c2d.translate(-cx, -(py + PLATE_H / 2))
    c2d.fillStyle = 'rgba(0,0,0,.28)'; roundRect(x, py + 3, w, PLATE_H, 9); c2d.fill()
    // 樂園版的字牌是奶油色金邊（跟狀態列同一套），字是深咖啡；答對變綠、答錯變紅照舊
    c2d.fillStyle = PARK
      ? (e.good > 0 ? '#d8f3c2' : e.bad > 0 ? '#ffd9d4' : '#fff6dc')
      : (e.good > 0 ? '#3f7a34' : e.bad > 0 ? '#8c3730' : '#2f2519')
    roundRect(x, py, w, PLATE_H, 9); c2d.fill()
    c2d.strokeStyle = PARK
      ? (e.good > 0 ? '#5fae3c' : e.bad > 0 ? '#d4574c' : '#d29a32')
      : (e.good > 0 ? '#a8e07a' : e.bad > 0 ? '#ff9a94' : '#8a6b45')
    c2d.lineWidth = 2.5; c2d.stroke()
    c2d.strokeStyle = PARK ? 'rgba(255,255,255,.8)' : 'rgba(255,255,255,.16)'; c2d.lineWidth = 1.5
    c2d.beginPath(); c2d.moveTo(x + 8, py + 4); c2d.lineTo(x + w - 8, py + 4); c2d.stroke()
    c2d.fillStyle = PARK ? '#4a2e14' : '#fff'; c2d.font = PLATE_FONT
    c2d.textAlign = 'center'; c2d.textBaseline = 'middle'
    c2d.fillText(e.word.word, cx, py + PLATE_H / 2 + 1)
    c2d.restore()
  }

  /**
   * 飄字用的道具圖示。畫布畫不了 CSS 的 <img>，所以自己留一份。
   * **沒載好就不畫**——沒載完的圖 drawImage 會丟例外，畫面會直接定住。
   */
  const popIcons = new Map<string, HTMLImageElement>()
  function popIcon(name: string): HTMLImageElement | null {
    let im = popIcons.get(name)
    if (!im) {
      im = new Image()
      // 樂園版有新產的愛心和水晶；寒霜等道具圖示還沒產，照舊用像素圖示
      im.src = PARK && (name === 'heart' || name === 'crystal') ? pUrl(name) : iconUrl(name as 'frost')
      popIcons.set(name, im)
    }
    return im.complete && im.naturalWidth > 0 ? im : null
  }

  // ---------------------------------------------------------------- UI
  function syncUI() {
    elHp.innerHTML = hudIcon('heart', 15) + ' ' + Math.max(0, S.hp)
    elCoin.innerHTML = hudIcon('crystal', 15) + ' ' + S.crystals
    elWave.textContent = `第 ${S.wave} / ${rules.waves.length} 波`
    const build = S.phase === 'build'
    elTray.hidden = !build
    elGo.textContent = '開始第 ' + S.wave + ' 波'
    elSay.disabled = !S.target
    const sel = S.selected !== null ? S.towers.find((t) => t.slot === S.selected) : undefined
    elSell.hidden = !sel
    if (sel) {
      const back = refundOf(TOWERS[sel.kind].cost, sel.builtAtWave < S.wave)
      elSell.innerHTML = `拆除 ${TOWERS[sel.kind].name}（退 ${back} ${iconImg('crystal', 13)}）`
    }
    if (PARK) { syncCalls(); if (!build) closeRing(); syncGuide() }
    syncPet()
  }

  /**
   * 狀態列：正在生效的道具效果 ＋ 倒數條。
   *
   * 每一格都重畫太浪費，所以只在顯示出來的秒數變了才重建 DOM。
   */
  let buffSig = ''
  function syncBuffs() {
    const sig = S.buffs.map((b) => b.id + ':' + Math.ceil(b.left)).join(',')
    if (sig === buffSig) return
    buffSig = sig
    elBuffs.innerHTML = S.buffs
      .map((b) => `<span class="td-buff"><i><img class="ic-img" src="${iconUrl(b.icon as 'frost')}" alt=""></i>${b.name}<b>${Math.ceil(b.left)}s</b>`
        + `<u style="width:${Math.max(0, Math.min(100, (b.left / b.dur) * 100)).toFixed(1)}%"></u></span>`)
      .join('')
  }

  function syncQuiz() {
    if (listening(S.target)) {
      // 聽音幽靈：不給中文，只念英文
      elEmoji.textContent = '👂'
      elZh.textContent = '聽聽看！'
      elHint.textContent = '點出剛剛念的那個字（沒聽清楚就按「再聽一次」）'
    } else if (S.target) {
      // 題目的 emoji 是題庫的內容不是介面圖示，所以照樣用 textContent
      elEmoji.textContent = S.target.word.emoji
      elZh.textContent = S.target.word.zh
      elHint.textContent = `（${S.target.word.pos}）點出寫著這個字的怪`
    } else if (S.phase === 'build') {
      elEmoji.innerHTML = iconImg('shield', 24)
      elZh.textContent = '準備防守'
      elHint.textContent = '點空地蓋塔，點已有的塔可以拆掉'
    } else {
      elEmoji.textContent = '⏳'
      elZh.textContent = '怪物進場中'
      elHint.textContent = '等牠們走進來'
    }
    elSay.disabled = !S.target
    // 聽音題：重播鈕變成寫字、會發亮的大鈕，一眼找得到
    const lis = listening(S.target)
    elSay.classList.toggle('wide', lis)
    elSay.classList.toggle('td-say-hot', lis)
    elSay.textContent = lis ? '🔊 再聽一次' : '🔊'
  }

  // ---------------------------------------------------------------- 輸入
  /**
   * 點到哪一隻。字牌（上面寫字的那塊）優先：字牌有 plates.ts 推開，不會疊。
   * 身體會疊——路線交叉的關（例如第 8 關）怪擠在交叉口，以前是「迴圈先碰到哪隻算哪隻」，
   * 小朋友明明點在對的那隻身上卻算到旁邊那隻（2026-09-26 🌙 回報「交叉口會亂掉」）。
   * 所以身體疊在一起時，裡面有題目那隻就算點到牠。
   */
  function pickHit(x: number, y: number): Enemy | null {
    let plate: Enemy | null = null
    const bodies: Enemy[] = []
    let near: Enemy | null = null
    let nd = 46
    for (const e of S.enemies) {
      if (!e.entered) continue // 還沒完全進場的怪不能被點
      const py = plateY(e)
      const inPlate = x >= e.px - e.pw / 2 - 4 && x <= e.px + e.pw / 2 + 4 && y >= py - 4 && y <= py + PLATE_H + 4
      if (inPlate) { plate = e; break }
      const by = e.kind === 'bat' ? e.y - 22 : e.y // 蝙蝠的身體畫在半空中
      const inBody = x >= e.x - 30 && x <= e.x + 30 && y >= by - 48 && y <= by + 6
      if (inBody) { bodies.push(e); continue }
      const d = Math.min(Math.hypot(e.x - x, e.y - 22 - y), Math.hypot(e.px - x, py + PLATE_H / 2 - y))
      if (d < nd) { nd = d; near = e }
    }
    if (plate) return plate
    if (bodies.length) return bodies.find((e) => e === S.target) ?? bodies[0]
    return near
  }

  function onPointerDown(ev: PointerEvent) {
    if (S.phase === 'done' || paused) return
    ctx.audio.unlock()
    const r = cv.getBoundingClientRect()
    const x = ((ev.clientX - r.left) * W) / r.width
    const y = ((ev.clientY - r.top) * H) / r.height

    if (S.phase === 'battle') {
      if (placing) { placePetAt(x, y); return } // 鼯鼠滑翔換位置
      const hit = pickHit(x, y)
      if (hit) tapEnemy(hit)
      else S.rings.push({ x, y, r: 6, max: 30, life: 0.3, dur: 0.3, color: 'rgba(255,255,255,.7)' })
      return
    }
    if (placing) { placePetAt(x, y); return }
    for (let i = 0; i < SLOTS.length; i++) {
      if (Math.hypot(SLOTS[i].x - x, SLOTS[i].y - 16 - y) < 42) {
        if (!PARK) return tapSlot(i)
        // 樂園版：點塔位跳出圓盤選單（Kingdom Rush 那一套），再點一次同一格就收起來
        if (ringSlot === i) { closeRing(); S.selected = null; return syncUI() }
        return openRing(i)
      }
    }
    if (PARK) closeRing()
    S.selected = null
    syncUI()
  }

  cv.addEventListener('pointerdown', onPointerDown)

  const cards = [...root.querySelectorAll<HTMLButtonElement>('.td-card')]
  for (const btn of cards) {
    btn.addEventListener('click', () => {
      ctx.audio.unlock(); ctx.audio.play('ui-tap')
      for (const b of cards) b.classList.remove('td-sel')
      btn.classList.add('td-sel')
      S.picked = btn.dataset.kind!
    })
  }
  elGo.addEventListener('click', () => { ctx.audio.unlock(); ctx.audio.play('ui-tap'); startWave() })
  elSell.addEventListener('click', sellSelected)
  elSay.addEventListener('click', () => { if (S.target) speak(S.target.word.word) })
  // 聽音題時點題目框（👂 聽聽看！）也再念一次
  $<HTMLElement>('.td-quiz').addEventListener('click', () => { if (listening(S.target)) speak(S.target!.word.word) })

  // ---------------------------------------------------------------- 樂園版：圓盤選單與開波鈕
  const pUrl = (k: string) => `${import.meta.env.BASE_URL}td-park/p-${k}.webp`.replace(/([^:])\/{2,}/g, '$1/')
  /** 狀態列的小圖。樂園版換成新產的那幾張，其他章照舊用像素圖示。 */
  function hudIcon(name: 'heart' | 'crystal', size: number) {
    return PARK ? `<img class="ic-img" src="${pUrl(name)}" width="${size}" height="${size}" alt="">` : iconImg(name, size)
  }

  /** 畫布座標 → 戰場（.td-stage）裡的 CSS 位置。畫布會被縮放、置中，所以每次都重算。 */
  function toStage(x: number, y: number) {
    const r = cv.getBoundingClientRect()
    const st = (cv.parentElement as HTMLElement).getBoundingClientRect()
    return { left: r.left - st.left + (x * r.width) / W, top: r.top - st.top + (y * r.height) / H, k: r.width / W }
  }

  let ringSlot: number | null = null
  /** 圓盤上按了第一下、等著確認的那一顆（'archery'／'barracks'／'sell'） */
  let ringPick: string | null = null
  /**
   * 圓盤選單：空塔位跳兩顆（箭塔、軍營），已經蓋了的跳一顆拆除。
   * 只是換一種點法，背後還是同一個 tapSlot／sellSelected，所以規則、價錢、退費都一樣。
   *
   * **要按兩下**（2026-10-10 Chuck 試玩：點一下就蓋好，很容易誤觸）。
   * 第一下只是「選」：地圖上先畫出那座塔的虛影和射程，鈕上寫「再點一次」；
   * 同一顆再點一次才真的蓋。跟 Kingdom Rush 一樣。
   */
  function openRing(idx: number) {
    ringSlot = idx
    ringPick = null
    S.selected = idx
    renderRing()
    elRing.hidden = false
    ctx.audio.play('ui-tap')
    syncUI()
  }
  function renderRing() {
    if (ringSlot === null) return
    const idx = ringSlot
    const t = S.towers.find((x) => x.slot === idx)
    const p = toStage(SLOTS[idx].x, SLOTS[idx].y - 30)
    // 手機上畫布縮得很小，鈕跟著縮，但不小於大拇指按得到的 46px
    const sz = Math.max(46, Math.min(62, 62 * p.k))
    const u = sz / 62
    const gap = 74 * u // 兩顆鈕中心離塔位多遠：拉開一點，手指才不會一次壓到兩顆

    type Item = { act: string; pic: string; label: string; off?: boolean }
    const items: Item[] = []
    if (t) {
      const up = upgradeCost(t.kind, t.level)
      if (up) items.push({ act: 'upgrade', pic: 'upgrade', label: `升到 Lv.${t.level + 1}（${up}）`, off: S.crystals < up })
      const back = refundOf(spentOn(t.kind, t.level), t.builtAtWave < S.wave)
      items.push({ act: 'sell', pic: 'hammer', label: `拆除（退 ${back}）` })
    } else {
      // 這一關蓋得到的塔（新塔照關卡解鎖），圖示是 td-park/p-<圖>.webp
      for (const k of BUILDABLE) {
        const spec = TOWERS[k]
        const pic = k === 'archery' ? 'bow' : k === 'barracks' ? 'shield' : k
        items.push({ act: k, pic, label: `${spec.name} ${spec.cost}`, off: S.crystals < spec.cost })
      }
    }

    // 兩顆左右排在塔位兩側；三顆以上排成塔位上方一整排，間距要放得下鈕底下那行字
    const n = items.length
    const step = n <= 2 ? gap * 2 : Math.max(sz + 18, 78)
    // 太靠畫面邊緣就往裡挪，太靠上就改放到塔位下面
    const st = (cv.parentElement as HTMLElement).getBoundingClientRect()
    const half = ((n - 1) * step) / 2 + sz / 2 + 6
    const left = Math.max(half, Math.min(st.width - half, p.left))
    const below = p.top - 46 * u - sz / 2 - 26 < 0
    const dy = below ? 58 * u : -46 * u
    elRing.style.left = left + 'px'
    elRing.style.top = p.top + 'px'
    const spot = (i: number) => ({ x: (i - (n - 1) / 2) * step, y: dy })
    const btn = (it: Item, i: number) => {
      const on = ringPick === it.act
      const q = spot(i)
      const face = it.pic.startsWith('emoji:') ? `<b class="td-rb-emo">${it.pic.slice(6)}</b>` : `<img src="${pUrl(it.pic)}" alt="">`
      const hint = it.act === 'sell' ? '再點一次拆掉' : it.act === 'upgrade' ? '再點一次升級' : '再點一次蓋'
      return `<button class="td-rb${it.off ? ' off' : ''}${on ? ' on' : ''}" data-act="${it.act}" style="left:${q.x}px;top:${q.y}px;width:${sz}px;height:${sz}px">`
        + `${face}${on ? '<i>✓</i>' : ''}<span>${on ? hint : it.label}</span></button>`
    }
    elRing.innerHTML = items.map(btn).join('')
  }
  function closeRing() {
    ringSlot = null
    ringPick = null
    elRing.hidden = true
  }
  elRing.addEventListener('pointerdown', (ev) => ev.stopPropagation())
  elRing.addEventListener('click', (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('.td-rb')
    if (!b || ringSlot === null) return
    ctx.audio.unlock()
    const idx = ringSlot
    const act = b.dataset.act!
    const t = S.towers.find((x) => x.slot === idx)
    const need = act === 'sell' ? 0 : act === 'upgrade' ? (t ? upgradeCost(t.kind, t.level) : 0) : TOWERS[act].cost
    if (S.crystals < need) {
      toast('水晶不夠，還差 ' + (need - S.crystals) + ' 顆')
      return
    }
    // 第一下：選起來、預覽；第二下（同一顆）才算數
    if (ringPick !== act) {
      ringPick = act
      ctx.audio.play('ui-tap')
      renderRing()
      return
    }
    closeRing()
    if (act === 'sell') { S.selected = idx; sellSelected(); return }
    if (act === 'upgrade') { S.selected = null; upgradeTower(idx); return }
    S.picked = act
    S.selected = null
    tapSlot(idx)
  })

  /**
   * 開波鈕：每條路進場的地方放一顆骷髏盾牌（Kingdom Rush 的「召喚下一波」），
   * 另外右下角有一顆大大的「開戰」——試玩時 Chuck 說擺好塔之後不知道怎麼讓怪進來，
   * 路口那顆太小、又跟地圖混在一起。兩種都一樣是開始這一波。
   */
  const ENTRIES = (() => {
    const out: Point[] = []
    for (const pts of PATHS) {
      const L = pathLength(pts)
      for (let d = 0; d < L; d += 4) {
        const p = pointAt(pts, d)
        if (p.x >= 34) {
          if (!out.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 70)) out.push(p)
          break
        }
      }
    }
    return out
  })()
  let callsSig = ''
  function syncCalls() {
    const show = S.phase === 'build'
    const ready = S.towers.length > 0
    const r = cv.getBoundingClientRect()
    const sig = show + ':' + ready + ':' + S.wave + ':' + Math.round(r.width) + 'x' + Math.round(r.height) + ':' + Math.round(r.left) + ',' + Math.round(r.top)
    if (sig === callsSig) return
    callsSig = sig
    if (!show) { elCalls.innerHTML = ''; return }
    const corner = toStage(W - 14, H - 14)
    elCalls.innerHTML = ENTRIES.map((p) => {
      const q = toStage(p.x, p.y)
      const sz = Math.max(42, Math.min(58, 58 * q.k))
      return `<button class="td-call${ready ? ' ready' : ''}" style="left:${q.left}px;top:${q.top}px;width:${sz}px;height:${sz}px" aria-label="開始第 ${S.wave} 波">`
        + `<img src="${pUrl('skull')}" alt=""><span>開戰</span></button>`
    }).join('')
      + `<button class="td-start${ready ? ' ready' : ''}" style="right:${(cv.parentElement as HTMLElement).getBoundingClientRect().width - corner.left}px;bottom:${(cv.parentElement as HTMLElement).getBoundingClientRect().height - corner.top}px">`
      + `<img src="${pUrl('skull')}" alt=""><b>開戰！</b><small>第 ${S.wave} / ${rules.waves.length} 波</small></button>`
  }
  elCalls.addEventListener('pointerdown', (ev) => ev.stopPropagation())
  elCalls.addEventListener('click', (ev) => {
    if (!(ev.target as HTMLElement).closest('.td-call, .td-start')) return
    ctx.audio.unlock(); ctx.audio.play('ui-tap')
    closeRing()
    startWave()
  })

  /**
   * 開場引導（2026-10-10 Chuck 試玩：一進去一片地圖，不知道要從哪裡開始）。
   * 戰場上方一條說明，地圖上有一支金色箭頭指著「現在該點哪裡」：
   *   ① 還沒蓋塔 → 指一塊空地
   *   ② 蓋好了   → 指右下角的開戰
   *   開戰那一刻 → 路口閃紅色箭頭，說怪從這裡進來
   * 只有第一波會一步一步教；後面幾波只留一句短的。
   */
  function guideText(): string {
    if (S.phase !== 'build') return ''
    if (!S.towers.length) return ringPick ? '同一顆再點一次，塔就蓋好了' : ringSlot !== null ? '選一種塔：箭塔會射怪、軍營會派兵擋路' : '① 點一塊閃金光的石板空地，蓋一座塔'
    if (PET_ON && pet && !pet.placed && needsDeploy(pet.spec) && pet.spec.home !== 'castle')
      return placing
        ? (pet.spec.home === 'path' ? `點一下發亮的路，把${pet.name}擺在那裡擋怪` : `點一下發亮的空地，把${pet.name}擺在那裡`)
        : `② 帶${pet.name}上場：點左下角牠的卡片，再點地圖擺好（要 ${pet.spec.cost} 顆水晶）`
    if (S.wave === 1) return '② 塔蓋好了！可以再多蓋幾座；準備好就按右下角「開戰！」'
    return `第 ${S.wave} 波要來了：可以再蓋塔、點已經蓋好的塔升級，準備好就按「開戰！」`
  }
  let guideSig = ''
  function syncGuide() {
    const g = guideText()
    if (g === guideSig) return
    guideSig = g
    elGuide.textContent = g
    elGuide.hidden = !g
  }
  /** 開戰後幾秒內，路口閃紅箭頭 */
  let incoming = 0
  function drawGuideArrows() {
    if (S.phase === 'build' && !S.towers.length && ringSlot === null) {
      // 指最靠近路口的那塊空地：怪先經過那裡，蓋那邊最有用
      const free = SLOTS.map((s, i) => ({ s, i })).filter(({ i }) => !S.towers.some((t) => t.slot === i))
      const tgt = free.sort((a, b) => a.s.x - b.s.x)[0]?.s
      if (tgt) arrow(tgt.x, tgt.y - 44 - Math.abs(Math.sin(S.t * 4)) * 10, '#ffd24a', Math.PI / 2)
    }
    if (incoming > 0) {
      const a = Math.min(1, incoming) * (0.6 + 0.4 * Math.abs(Math.sin(S.t * 8)))
      c2d.save(); c2d.globalAlpha = a
      for (const p of ENTRIES) arrow(p.x + 60 + Math.sin(S.t * 8) * 6, p.y, '#ff5a4a', 0)
      c2d.restore()
    }
  }
  /** 一支粗粗的卡通箭頭，尖端在 (x, y)，rot＝0 朝右、π/2 朝下 */
  function arrow(x: number, y: number, color: string, rot: number) {
    c2d.save()
    c2d.translate(x, y); c2d.rotate(rot)
    c2d.beginPath()
    c2d.moveTo(0, 0); c2d.lineTo(-20, -18); c2d.lineTo(-20, -8); c2d.lineTo(-40, -8)
    c2d.lineTo(-40, 8); c2d.lineTo(-20, 8); c2d.lineTo(-20, 18); c2d.closePath()
    c2d.lineJoin = 'round'; c2d.lineWidth = 5; c2d.strokeStyle = '#ffffff'; c2d.stroke()
    c2d.fillStyle = color; c2d.fill()
    c2d.lineWidth = 2; c2d.strokeStyle = 'rgba(80,40,10,.6)'; c2d.stroke()
    c2d.restore()
  }

  // 視窗一變大小，畫布就跟著縮放，鈕的位置要重算；圓盤直接收起來
  const ro = new ResizeObserver(() => { if (PARK) { closeRing(); callsSig = ''; syncCalls() } })
  ro.observe(cv)

  // ---------------------------------------------------------------- 劇情（data/story.ts）
  /** 看過哪幾關的劇情：記在這台瀏覽器裡。拿不到（私密視窗）就每次都演，不會壞。 */
  const STORY_KEY = 'td-story-seen'
  function seenSet(): Set<string> {
    try { return new Set(JSON.parse(localStorage.getItem(STORY_KEY) || '[]') as string[]) } catch { return new Set() }
  }
  function seenStory(part: 'before' | 'after') { return seenSet().has(level.id + ':' + part) }
  function markStory(part: 'before' | 'after') {
    try {
      const s = seenSet(); s.add(level.id + ':' + part)
      localStorage.setItem(STORY_KEY, JSON.stringify([...s]))
    } catch { /* 存不了就算了 */ }
  }

  /**
   * 一句一句演：頭像＋名字＋台詞，點一下換下一句，右上角可以整段跳過。
   * 演的時候遊戲暫停（備戰階段本來就不動；結算前的那段是遊戲已經結束了）。
   */
  function showStory(lines: Line[], done?: () => void) {
    if (!lines.length) { done?.(); return }
    let i = 0
    const wasPaused = paused
    paused = true
    const close = () => {
      elStory.hidden = true
      elStory.onclick = null
      paused = wasPaused
      last = performance.now()
      done?.()
    }
    const render = () => {
      const ln = lines[i]
      const sp = SPEAKERS[ln.who]
      elStory.innerHTML = `<div class="td-story-box${ln.who === 'lumi' ? '' : ' foe'}">`
        + `<span class="td-story-face"><img src="${(import.meta.env.BASE_URL + facePath(ln.who)).replace(/([^:])\/{2,}/g, '$1/')}" alt="${sp.face}"></span>`
        + `<div class="td-story-txt"><b>${sp.name}</b><p>${ln.text}</p></div>`
        + `<span class="td-story-next">${i < lines.length - 1 ? '點一下繼續 ▶' : '開始！'}</span>`
        + `</div><button class="td-story-skip">跳過</button>`
    }
    elStory.onclick = (ev) => {
      ev.stopPropagation()
      ctx.audio.unlock(); ctx.audio.play('ui-tap')
      if ((ev.target as HTMLElement).closest('.td-story-skip') || ++i >= lines.length) return close()
      render()
    }
    elStory.addEventListener('pointerdown', (ev) => ev.stopPropagation())
    render()
    elStory.hidden = false
  }

  const BEFORE = storyBefore(level)
  if (BEFORE.length) {
    elLore.hidden = false
    elLore.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (S.phase === 'build') showStory(BEFORE)
    })
    elLore.addEventListener('pointerdown', (ev) => ev.stopPropagation())
    // 看完（或按跳過）才記成看過：開發模式 React 會把畫面掛兩次，一掛上就記的話第二次就不演了
    if (!seenStory('before')) showStory(BEFORE, () => markStory('before'))
  }

  // ---------------------------------------------------------------- 主迴圈
  let last = performance.now()
  let artKick = last
  function loop(now: number) {
    if (dead) return
    const real = Math.min(0.05, (now - last) / 1000)
    last = now
    meter(real)
    // 頓幀：這幾格遊戲時間停住；慢動作：遊戲時間變慢。特效自己照真實時間走
    let dt = real
    if (stopT > 0) { stopT -= real; dt = 0 } else if (slowT > 0) { slowT -= real; dt *= 0.35 }
    fxStep(real)
    if (S.phase !== 'done' && !paused && dt > 0) update(slow ? dt * 0.7 : dt)
    // 地圖的圖還沒到就每三秒再敲一次。loadArt 正在跑就跟著同一趟，
    // 上一趟放棄了才會重開，所以在關卡裡也救得回來，不用退出去重進。
    if (!img[PARK ? 'p-castle' : 'tiles'] && now - artKick > 3000) { artKick = now; void (PARK ? loadArt(parkKeys) : loadArt()) }
    syncBuffs()
    autoReplay()
    owlStep()
    if (PARK) { syncGuide(); if (incoming > 0) incoming -= real }
    // 畫面震：整張稍微放大一點點再移，邊邊不會露出上一格
    if (camT > 0 && camPx > 0) {
      c2d.save()
      const k = Math.min(1, camT / 0.12)
      c2d.translate(W / 2 + (Math.random() * 2 - 1) * camPx * k, H / 2 + (Math.random() * 2 - 1) * camPx * k)
      c2d.scale(1 + (2.2 * camPx) / W, 1 + (2.2 * camPx) / W)
      c2d.translate(-W / 2, -H / 2)
      draw()
      c2d.restore()
    } else draw()
    if (flashA > 0) { c2d.fillStyle = 'rgba(255,255,255,' + flashA + ')'; c2d.fillRect(0, 0, W, H) }
    raf = requestAnimationFrame(loop)
  }

  void (PARK ? loadArt(parkKeys) : loadArt())

  // 開發模式下把內部狀態開出來，自動測試才驗得到難度曲線與出題漏洞。
  // 正式版 build 會整段消失（import.meta.env.DEV 在 production 是 false）。
  if (import.meta.env.DEV) {
    ;(window as unknown as { __td?: unknown }).__td = {
      S, SLOTS, level, tapEnemy, tapSlot, sellSelected, startWave, useItem, upgradeTower, showStory,
      pet: () => pet, placePetAt, petCast, choosePet, volley, petAfterCorrect,
    }
  }

  // 寵物：上次帶的那隻還在就帶牠，不然帶第一隻，都沒有就露米
  if (PET_ON) {
    let last = NaN
    try { last = Number(localStorage.getItem('td-pet')) } catch { /* 讀不到就第一隻 */ }
    choosePet(myPets.some((p) => p.id === last) ? last : last === 0 ? null : myPets[0]?.id ?? null)
  }
  syncUI(); syncQuiz()
  raf = requestAnimationFrame(loop)

  return {
    useItem,
    setPaused(on: boolean) {
      paused = on
      // 暫停期間時間會一直走，恢復時把 last 拉回來，不然會一口氣補一大格
      last = performance.now()
    },
    destroy() {
      dead = true
      unArt()
      ro.disconnect()
      cancelAnimationFrame(raf)
      cv.removeEventListener('pointerdown', onPointerDown)
      try { speechSynthesis.cancel() } catch { /* 有些瀏覽器沒有 */ }
      root.innerHTML = ''
    },
  }
}
