import { useCallback, useEffect, useRef, useState } from 'react'
import { Quiz, type QuizOptions } from '@/core/quiz'
import { Session, type SessionResult } from '@/core/session'
import { WordStat } from '@/core/wordStat'
import { needsCreation } from '@/core/character'
import { colorOf } from '@/data/cosmetics'
import { legionOf } from '@/data/legions'
import type {
  Character, GameModule, GameOutcome, LevelData, LevelProgress, Opponent, RaidLink, Skill, Staff, Student,
} from '@/core/types'
import { botOpponent, ghostOpponent } from '@/core/opponent'
import { CORE_WORDS, WORDS_BY_ID, wordsOfLevel } from '@/data/words'
import { bossRaid, towerDefense, tugOfWar } from '@/games'
import { BOSS_BY_ID, bossWords } from '@/data/bosses'
import { loadArt } from '@/games/tower-defense/art'
import { PARK_FACILITY, PARK_URL, repo } from '@/net'
import { playlogActive, playMark } from '@/net/playlog'
import type { LiveMatchInfo, SavedResult } from '@/net/repository'
import { liveLink } from '@/net/live'
import { raidLink } from '@/net/raid'
import type { RaidResult, RoomState } from '@/net/repository'
import { audio } from '@/audio'
import { Login } from './Login'
import { StaffAuth } from './StaffAuth'
import { LevelSelect } from './LevelSelect'
import { isParkKey } from '@/games/tower-defense/park'
import { GameHost } from './GameHost'
import { Result } from './Result'
import { Teacher } from './Teacher'
import { Admin } from './Admin'
import { Settings } from './Settings'
import { CreateCharacter } from './CreateCharacter'
import { Shop } from './Shop'
import { MyCharacter } from './MyCharacter'
import { Leaderboard } from './Leaderboard'
import { PeerProfile, Profile } from './Profile'
import { RoomList, RoomLobby, familiarity, useRoomList, useRoomState } from './Room'
import { Versus } from './Versus'
import { Camp } from './Camp'
import type { OwnedPet } from '@/data/pets'
import { FeedbackButton } from './Feedback'
import { Changelog } from './Changelog'
import { NoticeLayer } from './Notice'
import { ParkGate } from './ParkGate'
import { seedLook } from './looks'
import { LEVELS } from '@/data/levels'

type Screen =
  | 'boot' | 'login' | 'staff' | 'create' | 'select' | 'shop' | 'character' | 'board'
  | 'play' | 'result' | 'teacher' | 'admin' | 'settings' | 'rooms' | 'lobby' | 'versus'
  | 'profile' | 'peer' | 'blocked' | 'camp'

interface Playing {
  /** 對戰沒有關卡 */
  level: LevelData | null
  game: GameModule
  session: Session
  /**
   * 每種題型一份出題器，用到才開。
   *
   * 守塔只用得到一種（認得出來），兵推三種都用——三條兵種線就是三種題型。
   * **分開存而不是共用一份**：出題器裡有「剛出過的字」與複習權重，
   * 混在一起的話，剛用認字考過的字馬上又被拿來考拼寫，複習策略就亂了。
   */
  quizzes: Map<Skill, Quiz>
  /** 開新出題器用的條件（題庫、關卡難度上限、掌握度） */
  quizOpts: Omit<QuizOptions, 'skill'>
  /** 對戰模式才有 */
  opponent: Opponent | null
  /** 打的是哪個同學的分身。打電腦是 undefined */
  ghostOf?: string
  /** 真人即時對戰那一場。斷線接手時要知道接手的是分身還是電腦，所以整包留著。 */
  live?: LiveMatchInfo
  /** 魔王團戰那一場 */
  raid?: RaidLink
}

/** 旁支趣味關打贏了：記在這台瀏覽器（data/levels.ts SIDE_LEVELS），選關地圖用來插旗子 */
function markSideDone(id: string): null {
  try {
    const done = new Set<string>(JSON.parse(localStorage.getItem('td-side-done') || '[]'))
    done.add(id)
    localStorage.setItem('td-side-done', JSON.stringify([...done]))
  } catch { /* 存不了就算了，只是旗子 */ }
  return null
}

export function App() {
  // 開機先停在「進入中」，等確定沒有登入過才秀登入畫面。
  // 以前一開始就是 'login'，從樂園點進來（明明已經登入）會先閃一下舊的登入版面。
  const [screen, setScreen] = useState<Screen>('boot')
  const [showChangelog, setShowChangelog] = useState(false)
  const [student, setStudent] = useState<Student | null>(null)
  const [character, setCharacter] = useState<Character | null>(null)
  const [progress, setProgress] = useState<Map<string, LevelProgress>>(new Map())
  // 遊玩紀錄：建角色、選關這兩個畫面記一下，看新人是停在哪裡走掉的
  useEffect(() => { if (screen === 'create' || screen === 'select') playMark(screen) }, [screen])
  const [teacherOpen, setTeacherOpen] = useState<Set<string>>(new Set())
  const [stat, setStat] = useState<WordStat>(() => new WordStat())
  /** 寵物島的夥伴（寵物上戰場，2026-12-24）。進遊戲讀一次，每次開打前再讀一次 */
  const [pets, setPets] = useState<OwnedPet[]>([])
  const [playing, setPlaying] = useState<Playing | null>(null)
  const [result, setResult] = useState<
    { r: SessionResult; coins: number; exp: number; unlocked: string[]; raid?: RaidResult & { bossId: string }; time?: Character['time'] } | null>(null)
  const [rotateOff, setRotateOff] = useState(false)
  const [staff, setStaff] = useState<Staff | null>(null)
  /** 現在在哪一場房間裡。null＝沒參加。 */
  const [roomId, setRoomId] = useState<string | null>(null)
  /** 正在看誰的徽章牆（從排行榜點進去的） */
  const [peerId, setPeerId] = useState<string | null>(null)
  /** 樂園不讓進來的原因（park_can_enter）。null＝可以玩。 */
  const [blocked, setBlocked] = useState<string | null>(null)

  /**
   * 班上開著哪幾場，以及我在的那一場。玩的時候都不問——戰場那個迴圈不該被
   * 網路請求打斷，而且那時候也沒有東西需要更新。
   */
  const { rooms, refresh: refreshRooms } = useRoomList(
    student?.classCode ?? null,
    !!student && (screen === 'select' || screen === 'rooms'),
  )
  const { room, loaded: roomLoaded } = useRoomState(roomId, screen === 'lobby')

  /** 樂園的遊玩紀錄：學生登入、沒被擋在門口就算「在守護異世界」 */
  const inGame = !!student && !['boot', 'login', 'staff', 'blocked', 'teacher', 'admin'].includes(screen)
  useEffect(() => { playlogActive(inGame) }, [inGame])

  /**
   * 老師開放的關卡。以前只在登入時讀一次，老師上課當下按開放，
   * 已經登入的小朋友要登出再登入才看得到——看起來就像老師按了沒反應。
   * 回到選關畫面就重讀，停在選關畫面也每 20 秒再問一次。
   */
  const classCode = student?.classCode ?? null
  useEffect(() => {
    if (screen !== 'select' || !classCode) return
    let alive = true
    const tick = () => {
      // 管理員把設施改成維修中、老師把班上的開放關掉，停在選關畫面的人也要馬上知道
      void repo.canEnter(PARK_FACILITY).then((gate) => {
        if (!alive || gate.ok) return
        setBlocked(gate.reason ?? null); setScreen('blocked')
      })
      void repo.loadTeacherOpen(classCode)
        .then((ids) => {
          if (!alive) return
          setTeacherOpen((prev) =>
            prev.size === ids.length && ids.every((id) => prev.has(id)) ? prev : new Set(ids))
        })
        .catch(() => { /* 網路頓一下就留著上一次的 */ })
    }
    tick()
    const t = setInterval(tick, 20_000)
    return () => { alive = false; clearInterval(t) }
  }, [screen, classCode])

  /**
   * 結算中。打完一關要打好幾趟後端，這段時間遊戲已經停了、畫面是定住的，
   * 以前什麼都不顯示——小朋友按掉最後一隻怪之後看到的就是一個當掉的畫面。
   * error 不是 null 就是結算失敗，讓他按得了重試而不是被困在那裡。
   */
  const [settling, setSettling] = useState<{ error: string | null } | null>(null)
  const retryRef = useRef<(() => void) | null>(null)
  const settleRef = useRef<{ session: string; events: boolean; saved: SavedResult | null } | null>(null)

  /** 載入一位學生的全部東西並進到選關畫面。登入、註冊、換班都走這裡。 */
  const enter = useCallback(async (s: Student) => {
    // 先問樂園准不准進來（設施維修中、班上沒開放……）。不准就停在門口，進度先不載。
    const gate = await repo.canEnter(PARK_FACILITY)
    if (!gate.ok) {
      setStudent(s); setBlocked(gate.reason ?? null); setScreen('blocked')
      return
    }
    setBlocked(null)
    const [c, p, stats, open] = await Promise.all([
      repo.loadCharacter(s.id),
      repo.loadProgress(s.id),
      repo.loadWordStats(s.id),
      s.classCode ? repo.loadTeacherOpen(s.classCode) : Promise.resolve([]),
    ])
    setStudent(s)
    setCharacter(c)
    seedLook(s.id, c.look)
    setProgress(new Map(p.map((x) => [x.levelId, x])))
    setStat(WordStat.fromEntries(stats))
    setTeacherOpen(new Set(open))
    // 開機重算一次成就。不等它——徽章晚幾秒出現沒關係，但登入不能被它卡住。
    void repo.refreshAchievements().catch(() => {})
    // 還沒選過職業和頭像的人先去創角，不然他永遠不知道自己可以選
    setScreen(needsCreation(c) ? 'create' : 'select')
  }, [])

  /**
   * 選關畫面一出現就先去抓地圖素材。
   *
   * 以前是進關卡的那一刻才開始抓，46 張圖在手機上要好幾秒，
   * 這幾秒地圖就是一塊純綠色——Chuck 回報的就是這個。
   * 挑關卡的那段時間網路本來就是閒的，先抓完進去就直接有圖。
   */
  useEffect(() => {
    // 2026-10-10 起只先抓新畫風那一份（見 docs/image-loading.md）。舊的像素圖不在這裡抓：
    // 只有還用得到它們的畫面（二三章、對戰、團戰）進去時才由那個畫面自己抓，不跟第一章的地圖搶頻寬。
    // 2026-10-12：二、三章的雪地／草原怪和城堡只在打到那一章時才先抓（第一章的學生每次都多抓 300KB）
    if (screen !== 'select') return
    const nextLv = LEVELS.find((l) => !progress.get(l.id)?.clearedAt) ?? LEVELS[LEVELS.length - 1]
    const suf = nextLv.chapter === 2 ? '-snow' : nextLv.chapter === 3 ? '-meadow' : '#'
    void loadArt((k) => isParkKey(k) && (!(k.endsWith('-snow') || k.endsWith('-meadow')) || k.endsWith(suf)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen])

  /**
   * 開機時接回上次的身分。
   * 學生的 session 存在瀏覽器裡，所以小朋友不用每節課重打一次密碼。
   */
  useEffect(() => {
    void (async () => {
      try {
        // 從樂園教師入口按「細節頁」來的（?teacher）：同一個帳號也可能是學生（老師自己也玩），
        // 這時要先開老師頁，不然會直接進遊戲
        const asTeacher = new URLSearchParams(location.search).has('teacher')
        if (asTeacher) {
          const t = await repo.currentStaff()
          if (t) { setStaff(t); setScreen('teacher'); return }
        }
        const s = await repo.currentStudent()
        if (s) { await enter(s); return }
        const t = await repo.currentStaff()
        if (t) { setStaff(t); setScreen('teacher'); return }
      } catch { /* 接不回來就當沒登入，讓他自己登入 */ }
      setScreen((x) => (x === 'boot' ? 'login' : x))
    })()
  }, [enter])

  const login = useCallback(async (loginId: string, password: string) => {
    audio.unlock() // iOS 的第一次播放一定要綁在使用者的某一下點擊
    const { student: s, error } = await repo.login(loginId, password)
    if (error || !s) return error ?? '登入失敗'
    await enter(s)
    return null
  }, [enter])

  const register = useCallback(async (
    loginId: string, password: string, nickname: string, classCode: string,
  ) => {
    audio.unlock()
    try {
      await enter(await repo.register(loginId, password, nickname, classCode))
      return null
    } catch (e) {
      return e instanceof Error ? e.message : String(e)
    }
  }, [enter])

  const logout = useCallback(async () => {
    await repo.logout()
    await repo.staffLogout()
    setStudent(null); setCharacter(null); setStaff(null)
    setProgress(new Map()); setTeacherOpen(new Set()); setStat(new WordStat())
    setRoomId(null); setBlocked(null)
    setScreen('login')
  }, [])

  // 回到選關地圖就重讀寵物：剛在寵物島孵出、長大的夥伴，下一關就帶得上場
  useEffect(() => {
    if (screen !== 'select' || !student) return
    void repo.guardianPets().then(setPets).catch(() => {})
  }, [screen, student?.id])

  const startLevel = useCallback((level: LevelData): Session | null => {
    if (!student) return null
    audio.unlock()
    // 關卡描述地圖和怪，模式描述規則。這裡是 solo，但 Session 天生支援多人。
    const quizOpts = {
      words: wordsOfLevel(level),
      maxWordLevel: level.maxWordLevel,
      stat,
    }
    const session = new Session({
      mode: 'solo',
      gameId: towerDefense.id,
      level,
      participants: [{ studentId: student.id, nickname: student.nickname }],
      wordsById: WORDS_BY_ID,
      stat,
      // 旁支趣味關沒有首通獎勵（伺服器也沒有這幾關），當成已經過過
      alreadyCleared: !!level.rules.side || !!progress.get(level.id)?.clearedAt,
    })
    setPlaying({ level, game: towerDefense, session, quizzes: new Map(), quizOpts, opponent: null })
    setScreen('play')
    playMark(`battle:${level.id}`)
    return session
  }, [student, stat, progress])

  /**
   * 我大概多快。拿自己答對過的字的平均反應時間回推「每分鐘答得完幾題」，
   * 電腦對手的速度就照這個調。
   *
   * **為什麼不用固定難度**：量出來的結果是，一分鐘差四題勝率就到九成
   * （tools/test/tug-balance.mjs）。固定難度等於讓快的孩子每場都輾過去、
   * 慢的孩子每場都被輾，兩邊都不會想再玩。
   */
  const myRate = useCallback((): number => {
    const seen = stat.entries().filter((e) => e.correct > 0 && e.avgMs > 0)
    if (seen.length < 5) return 14      // 還沒資料就先當中等
    const avg = seen.reduce((n, e) => n + e.avgMs, 0) / seen.length / 1000
    return Math.max(8, Math.min(30, Math.round(60 / (avg + 0.6))))
  }, [stat])

  /**
   * 加入某一場魔王團戰。不指定就進老師那場（選關畫面那一條就是這樣用的）。
   * 失敗（密碼不對、滿了、開打了）把訊息交回畫面顯示。
   */
  const joinRoom = useCallback(async (id?: string, pass?: string): Promise<string | null> => {
    const b = BOSS_BY_ID.get(rooms.find((r) => r.id === id)?.bossId ?? '')
    try {
      setRoomId(await repo.joinRoom(id, pass, myRate(), b ? familiarity(b, stat) : undefined))
      setScreen('lobby')
      return null
    } catch (e) {
      setScreen('rooms')
      return e instanceof Error ? e.message.replace(/^.*?：/, '') : String(e)
    }
  }, [rooms, myRate, stat])

  /** 自己開一場魔王團戰。成功就直接進等待室。 */
  const openRaid = useCallback(async (bossId: string, pass: string | null): Promise<string | null> => {
    const b = BOSS_BY_ID.get(bossId)
    try {
      setRoomId(await repo.openRaid(bossId, pass, undefined, myRate(), b ? familiarity(b, stat) : undefined))
      setScreen('lobby')
      return null
    } catch (e) {
      return e instanceof Error ? e.message.replace(/^.*?：/, '') : String(e)
    }
  }, [myRate, stat])

  /**
   * 房主按了開打，等待室把我們推進來。座位、種子、每個人的速度都是伺服器定好的，
   * 每支手機拿到的一樣，戰場才算得一樣（見 games/boss-raid/lockstep.ts）。
   */
  const startRaid = useCallback((room: RoomState) => {
    if (!student || !room.seed) return
    const mine = room.seats.find((s) => s.me)
    const b = BOSS_BY_ID.get(room.bossId)
    if (!mine || !b) return
    audio.unlock()
    const session = new Session({
      mode: 'team',
      gameId: bossRaid.id,
      level: null,
      participants: [{ studentId: student.id, nickname: student.nickname }],
      wordsById: WORDS_BY_ID,
      stat,
      alreadyCleared: false,
    })
    const link = raidLink(repo, {
      roomId: room.id, bossId: room.bossId, seed: room.seed, seat: mine.seat, noListen: room.noListen,
      seats: room.seats.map((s) => ({
        seat: s.seat, studentId: s.studentId, nickname: s.nickname, rate: s.rate, me: s.me,
        legion: legionOf(s.equipped).id,
      })),
    })
    void repo.roomPlaying(room.id, session.id).catch(() => {})
    setPlaying({
      level: null, game: bossRaid, session, quizzes: new Map(),
      quizOpts: { words: bossWords(b), stat }, opponent: null, raid: link,
    })
    setScreen('play')
  }, [student, stat])

  /** 開一場對戰。v1 只打電腦，但對手是一串答題，之後換成真人這裡只改一行。 */
  const startVersus = useCallback((hardness: number, name: string) => {
    if (!student) return
    audio.unlock()
    const rate = Math.max(8, Math.min(30, Math.round(myRate() * hardness)))
    const quizOpts = { words: CORE_WORDS, stat }
    const session = new Session({
      mode: 'versus',
      gameId: tugOfWar.id,
      level: null,
      participants: [{ studentId: student.id, nickname: student.nickname }],
      wordsById: WORDS_BY_ID,
      stat,
      alreadyCleared: false,
    })
    setPlaying({
      level: null, game: tugOfWar, session, quizzes: new Map(), quizOpts,
      opponent: botOpponent({ name, rate, accuracy: 0.85, seed: Date.now() & 0xffff }),
    })
    setScreen('play')
  }, [student, stat, myRate])

  /**
   * 挑戰同學的分身：抓他最近一場的答題串，照原樣重播。
   * 跟打電腦差的只有對手那一行——引擎分不出來，本來就該分不出來。
   */
  const startGhost = useCallback(async (foeId: string): Promise<string | null> => {
    if (!student) return null
    audio.unlock()
    let g
    try { g = await repo.loadGhost(foeId) } catch { return '抓不到這一場，網路好一點再試一次' }
    if (!g) return '這位同學還沒有可以挑戰的紀錄'
    const session = new Session({
      mode: 'versus',
      gameId: tugOfWar.id,
      level: null,
      participants: [{ studentId: student.id, nickname: student.nickname }],
      wordsById: WORDS_BY_ID,
      stat,
      alreadyCleared: false,
    })
    setPlaying({
      level: null, game: tugOfWar, session, quizzes: new Map(), quizOpts: { words: CORE_WORDS, stat },
      opponent: ghostOpponent(g.nickname, g.moves, g.legion),
      ghostOf: g.studentId,
    })
    setScreen('play')
    return null
  }, [student, stat])

  /**
   * 真人即時對戰：配到人了（隨機或接受邀請）。
   *
   * 先把對方的分身抓好當備胎——他斷線或按了離開，剩下的時間改打分身；
   * 他還沒有分身（從來沒打完過一場）就是照他速度的電腦。
   */
  const startLive = useCallback(async (info: LiveMatchInfo) => {
    if (!student) return
    audio.unlock()
    const g = await repo.loadGhost(info.foe).catch(() => null)
    const fallback = g
      ? ghostOpponent(g.nickname, g.moves, g.legion)
      : botOpponent({ name: info.foeName, rate: info.foeRate, accuracy: 0.85, seed: Date.now() & 0xffff })
    const session = new Session({
      mode: 'versus',
      gameId: tugOfWar.id,
      level: null,
      participants: [{ studentId: student.id, nickname: student.nickname }],
      wordsById: WORDS_BY_ID,
      stat,
      alreadyCleared: false,
    })
    setPlaying({
      level: null, game: tugOfWar, session, quizzes: new Map(), quizOpts: { words: CORE_WORDS, stat },
      opponent: {
        name: info.foeName, isBot: false, legion: info.foeLegion, noListen: info.noListen,
        movesUntil: () => [],
        live: liveLink(repo, info, fallback),
      },
      live: info,
    })
    setScreen('play')
  }, [student, stat])

  /** 這一場被收掉了（開場的人離開、老師按結束）。等待室沒東西好等，回選關畫面。 */
  useEffect(() => {
    if (screen === 'lobby' && roomId && roomLoaded && !room) {
      setRoomId(null); setScreen('select')
    }
  }, [screen, room, roomLoaded, roomId])

  const finish = useCallback(async (outcome: GameOutcome) => {
    if (!playing || !student || !character) return
    const r = playing.session.finish(outcome)
    const me = r.scores[0]
    if (playing.level) playMark(`${outcome.win ? 'win' : 'lose'}:${playing.level.id}`)
    retryRef.current = () => void finish(outcome)
    setSettling({ error: null })

    // 重試時答題事件不能再送一次——submit_answers 是照單全收的，
    // 送兩次金幣就變兩倍。所以記住送到哪一步了，重按只跑還沒成功的那幾步。
    const step = settleRef.current?.session === playing.session.id
      ? settleRef.current
      : (settleRef.current = { session: playing.session.id, events: false, saved: null })

    try {
      // 事件先寫，其他一切都是從事件算出來的
      if (!step.events) { await repo.appendEvents(r.events); step.events = true }

      // 這三趟彼此不相干，一起送。本來是一趟等一趟，手機網路差的時候
      // 小朋友要對著一個定住的畫面等上好幾秒。
      //
      // 星星、通關、首通獎金都由伺服器從這一場的答題事件算，畫面顯示的是它回的那份，
      // 不是我們自己算的。前端算出來的 r.stars 只拿來畫結算動畫。
      //
      // 對戰沒有關卡，所以沒有星星也沒有通關可存——但金幣、經驗、掌握度照算，
      // 因為那三個本來就只從答對來，跟你在玩哪個遊戲無關。
      const lv = playing.level
      const [saved, stats] = await Promise.all([
        // 旁支趣味關不存星星與通關（伺服器沒有這幾關），打贏記在這台瀏覽器
        !lv || lv.rules.side ? (outcome.win && lv ? markSideDone(lv.id) : null) : step.saved ?? repo.saveResult({
          levelId: lv.id,
          sessionId: playing.session.id,
          win: outcome.win,
          survival: outcome.survival,
        }),
        repo.loadWordStats(student.id),
        repo.saveCharacter({
          ...character,
          coins: character.coins + me.coins,
          exp: character.exp + me.exp,
        }),
      ])
      step.saved = saved
      const nextProgress = saved?.progress

      setStat(WordStat.fromEntries(stats))
      // 金幣以資料庫為準再讀一次回來。接了後端之後真正算數的是伺服器，
      // 前端那份只是為了讓數字立刻跳出來給小朋友看；兩邊算式一致（有對帳測試），
      // 萬一哪天漂移了，這一行會讓它立刻現形，而不是默默越差越多。
      const fresh = await repo.loadCharacter(student.id)
      setCharacter(fresh)
      if (lv && nextProgress) setProgress((m) => new Map(m).set(lv.id, nextProgress))
      // 結算畫面上的星星也要是伺服器那一份，不然畫面上三顆、選關畫面上一顆，
      // 小朋友只會覺得星星會不見。
      // 兵推：把這一場的輸贏記下來。答題事件看不出「三線通吃」「逆轉勝」
      // 這些事，所以戰報要另外存一筆；同一場重送不會變成兩筆。
      if (!lv && outcome.versus && playing.opponent) {
        // **打電腦、打分身都不算勝場**（戰旗），只有跟真人打到最後的那一場送 'student'。
        // 真人對戰中途對方斷線、改打分身的，照接手的是誰記。
        const live = playing.live
        const kind = live
          ? (outcome.versus.liveToEnd ? 'student' : playing.opponent.live?.fallback.isGhost ? 'ghost' : 'cpu')
          : playing.ghostOf ? 'ghost' : 'cpu'
        await repo.recordVersusMatch({
          sessionId: playing.session.id,
          opponentKind: kind,
          opponentStudent: live ? live.foe : playing.ghostOf,
          liveMatch: live?.id,
          opponentName: playing.opponent.name,
          // 這一場自己的答題串。存下來，同學挑戰你的時候打的就是它。
          moves: outcome.versus.moves,
          won: outcome.win,
          front: outcome.versus.front,
          lowestFront: outcome.versus.lowestFront,
          linesUsed: outcome.versus.linesUsed,
          topTier: outcome.versus.topTier,
        }).catch((e) => { console.warn('記戰績失敗', e) })
      }

      // 魔王團戰：回報輸贏。**兩個人都說贏伺服器才認**，隊友還沒回報的話隔兩秒再問，
      // 最多問十秒——認了之後才有外框、才算打倒次數，成就重算要排在它後面。
      let raidRes: (RaidResult & { bossId: string }) | undefined
      if (playing.raid && outcome.raid && !outcome.raid.kickedOut) {
        const rd = outcome.raid
        for (let i = 0; i < 6; i++) {
          const res = await repo.raidResult(playing.raid.roomId, rd.won, rd.dealt, rd.correct, playing.session.id)
            .catch(() => null)
          if (res) raidRes = { ...res, bossId: playing.raid.bossId }
          if (!rd.won || res?.confirmed) break
          await new Promise((ok) => setTimeout(ok, 2000))
        }
      }

      // 成就重算。放在最後而且吞掉錯誤：徽章晚一點出現沒關係，
      // 但不能因為它失敗就讓小朋友看不到結算畫面。
      const unlocked = await repo.refreshAchievements().catch(() => [] as string[])
      // 解到新徽章（或第一次打倒魔王）就把角色再讀一次——外框是直接放進背包的
      if (unlocked.length || raidRes?.first) setCharacter(await repo.loadCharacter(student.id))

      const bonusCoins = saved?.bonusCoins ?? 0
      setResult({
        // 時光幣模式：這一場換到幾枚，就是錢包前後差多少（首次通關獎勵也算在裡面，不另外列）
        r: { ...r, stars: nextProgress?.stars ?? 0, bonusCoins: fresh.time ? 0 : bonusCoins },
        coins: fresh.time ? Math.max(0, fresh.coins - character.coins) : me.coins + bonusCoins,
        exp: me.exp, unlocked, raid: raidRes, time: fresh.time,
      })
      setSettling(null)
      setScreen('result')
      // 在房間裡的話，跟老師說我打完了。不等它——晚一點才看到沒關係，
      // 但不能因為它慢就把結算畫面卡在後面。
      if (roomId) void repo.roomFinished(roomId).catch(() => {})
      if (playing.raid) setRoomId(null)
    } catch (e) {
      // 這裡以前沒有 catch：後端一失敗，畫面就永遠定在那一格，
      // 小朋友只看得到一個不會動的戰場。現在至少看得到發生什麼事、按得了重試。
      setSettling({ error: e instanceof Error ? e.message : String(e) })
    }
  }, [playing, student, character, progress, roomId])

  /**
   * 中途離開。已經答過的題目照樣寫進紀錄——學生真的答了那些題，
   * wordStat 和老師報表要看得到；金幣也照給，因為金幣本來就只從答對來。
   * 但不算通關：沒有星星、沒有首次通關獎勵。
   */
  const leave = useCallback(async () => {
    if (!playing || !student || !character) return
    // 真人對戰中途離開：跟對方說一聲，他那邊剩下的時間改打你的分身。
    // 不放在遊戲的 destroy 裡——開發版 React 會把畫面掛兩次，第一次拆掉時就會誤送「我離開了」。
    playing.opponent?.live?.close(true)
    // 魔王團戰中途離開：跟大家說一聲，大家那邊馬上由電腦接手我的座位
    playing.raid?.close(true)
    const r = playing.session.finish({ win: false, survival: 0, detail: '中途離開' })
    const me = r.scores[0]

    retryRef.current = () => void leave()
    setSettling({ error: null })

    const step = settleRef.current?.session === playing.session.id
      ? settleRef.current
      : (settleRef.current = { session: playing.session.id, events: false, saved: null })

    try {
      if (!step.events) { await repo.appendEvents(r.events); step.events = true }
      const [stats] = await Promise.all([
        repo.loadWordStats(student.id),
        repo.saveCharacter({
          ...character,
          coins: character.coins + me.coins,
          exp: character.exp + me.exp,
        }),
      ])
      setStat(WordStat.fromEntries(stats))
      // 中途離開一樣重算成就：他真的答了那些題，該拿的就要拿得到
      await repo.refreshAchievements().catch(() => [])
      setCharacter(await repo.loadCharacter(student.id))
      setSettling(null)
      setPlaying(null)
      // 中途離開就是退出這一場。掛在名單上顯示「進行中」卻其實沒在打，
      // 老師會一直等他，不如直接消失，想玩再從選關畫面按一次加入。
      if (roomId) { void repo.leaveRoom(roomId).catch(() => {}); setRoomId(null) }
      setScreen('select')
    } catch (e) {
      setSettling({ error: e instanceof Error ? e.message : String(e) })
    }
  }, [playing, student, character, roomId])

  /**
   * 道具真的生效了才扣。扣的動作走 repo，跟買一樣由伺服器算數，
   * 前端只是把回來的角色狀態換上去。
   */
  const useItem = useCallback(async (itemId: string) => {
    if (!character) return
    try {
      // 帶上「用在哪一場、哪一關」：成就要分得出通關的那一場有沒有用道具
      const items = await repo.consumeItem(
        itemId, playing?.session.id, playing?.level?.id)
      setCharacter((c) => (c ? { ...c, items } : c))
    } catch (e) {
      // 道具在戰場上已經生效了，這裡只是記帳失敗。不要把遊戲打斷，
      // 下一次讀角色就會回到伺服器的版本。
      console.warn('扣道具失敗', e)
    }
  }, [character, playing])

  const nextQuestion = useCallback((skill?: Skill) => {
    if (!playing) return null
    const want = skill ?? playing.game.skill
    let quiz = playing.quizzes.get(want)
    if (!quiz) {
      quiz = new Quiz({ ...playing.quizOpts, skill: want })
      playing.quizzes.set(want, quiz)
    }
    return quiz.next()
  }, [playing])

  return (
    <>
      {/*
        只有真的在玩的時候才勸人把手機轉橫的——守塔的路是橫著走的。
        登入、註冊、選關、老師後台這些都是直的表單和清單，直拿剛剛好。
        本來這塊蓋在每一個畫面上，手機直拿的人會看到一片黑幕蓋住登入畫面，
        以為網站壞了（第一個用的人就是這樣卡住的）。
      */}
      {screen === 'play' && (
        <div className={'rotate' + (rotateOff ? ' off' : '')} onClick={() => setRotateOff(true)}>
          <div style={{ fontSize: 44 }}>📱↻</div>
          <div>請把裝置轉成橫的<br /><span style={{ color: '#a8b89a', fontSize: 13 }}>守塔的路是橫著走的，橫拿看得比較清楚</span></div>
          <div style={{ color: '#a8b89a', fontSize: 13 }}>（點一下這裡可以直接開始）</div>
        </div>
      )}

      {/*
        版號：學生回報問題時，請他念角落這一行，就知道是哪一版出的事。
        玩的時候不顯示，免得擋到戰場。改版號只改 package.json。
      */}
      {/* 回報問題：登入後才有（要知道是誰回報的），玩的時候不顯示免得擋到戰場 */}
      {screen !== 'play' && (student || staff) && (
        <FeedbackButton screen={screen} levelId={playing?.level?.id}
          mode={playing ? (playing.raid ? 'raid' : playing.level ? 'td' : 'versus') : null}
          // 接上樂園時收件匣在樂園教師入口（#feedback），這裡只留寫回報，免得又開出英文版舊收件匣
          inbox={staff && !PARK_URL ? (staff.isAdmin ? 'admin' : 'teacher') : null} />
      )}

      {screen !== 'play' && (
        // 點下去看更新說明；測試站還會列出「待發布」（見 Changelog.tsx）
        <button className={'app-version' + (import.meta.env.MODE === 'staging' ? ' staging' : '')}
          onClick={() => setShowChangelog(true)} aria-label="更新說明">
          {/* 測試站（/dev/）接的是測試資料庫，標清楚免得跟正式站搞混 */}
          {import.meta.env.MODE === 'staging' ? '測試區 ' : 'Beta '}v{__APP_VERSION__.replace(/\.0$/, '')}
        </button>
      )}
      {showChangelog && <Changelog onClose={() => setShowChangelog(false)} />}
      {/* 網站公告／維修模式（public/notice.json），見 Notice.tsx */}
      <NoticeLayer playing={screen === 'play'} />

      {screen === 'boot' && (
        <div className="screen boot" role="status" aria-live="polite">
          <p>進入守護異世界…</p>
          <div className="dots"><i /><i /><i /></div>
        </div>
      )}

      {screen === 'login' && (
        <Login onLogin={login} onRegister={register}
          // 接上樂園之後，老師和家長一律去樂園的教師入口（開班、看全班進度都在那裡）
          onStaff={() => { if (PARK_URL) location.href = PARK_URL + 'teacher.html'; else setScreen('staff') }} />
      )}

      {screen === 'blocked' && student && (
        <ParkGate nickname={student.nickname} reason={blocked ?? '現在還不能進來'}
          onRetry={() => enter(student)} onLogout={() => void logout()} />
      )}

      {screen === 'staff' && (
        <StaffAuth
          onLogin={async (em, pw) => {
            try { setStaff(await repo.staffLogin(em, pw)); setScreen('teacher'); return null }
            catch (e) { return e instanceof Error ? e.message : String(e) }
          }}
          onSignUp={async (em, pw, dn, adult) => {
            try { setStaff(await repo.staffSignUp(em, pw, dn, adult)); setScreen('teacher'); return null }
            catch (e) { return e instanceof Error ? e.message : String(e) }
          }}
          onBack={() => setScreen('login')}
        />
      )}

      {screen === 'create' && character && (
        <CreateCharacter
          character={character}
          onDone={async (job, avatar) => {
            try {
              await repo.saveCharacter({ ...character, job })
              await repo.setAvatar(avatar)
              setCharacter({ ...character, job, avatar })
              // 新人建完角色直接開打第一關，不先停在選關地圖（2026-10-25：正式庫 115 人進來，
              // 48 人一場都沒打完就走了，中位數只待 0.7 分鐘）
              if (!progress.size) { startLevel(LEVELS[0]); return null }
              setScreen('select')
              return null
            } catch (e) {
              return e instanceof Error ? e.message : String(e)
            }
          }}
        />
      )}

      {screen === 'shop' && character && (
        <Shop
          character={character}
          onChanged={setCharacter}
          onBack={() => setScreen('select')}
          onCharacter={() => setScreen('character')}
        />
      )}

      {screen === 'character' && character && (
        <MyCharacter
          character={character}
          onChanged={setCharacter}
          onBack={() => setScreen('select')}
          onShop={() => setScreen('shop')}
        />
      )}

      {screen === 'board' && student && (
        <Leaderboard
          student={student}
          onOpen={(id) => { setPeerId(id); setScreen('peer') }}
          onBack={() => setScreen('select')}
        />
      )}

      {screen === 'profile' && student && character && (
        <Profile
          student={student} character={character}
          onCharacter={setCharacter}
          onBack={() => setScreen('select')}
        />
      )}

      {screen === 'peer' && peerId && (
        <PeerProfile studentId={peerId} onBack={() => setScreen('board')} />
      )}

      {screen === 'rooms' && student && (
        <RoomList
          rooms={rooms} stat={stat}
          cleared={new Set([...progress.values()].filter((p) => p.clearedAt).map((p) => p.levelId))}
          onJoin={joinRoom}
          onOpen={openRaid}
          onBack={() => setScreen('select')}
        />
      )}

      {screen === 'lobby' && room && (
        <RoomLobby
          room={room}
          onStart={startRaid}
          onLeave={() => void (async () => {
            if (roomId) await repo.leaveRoom(roomId).catch(() => {})
            setRoomId(null)
            await refreshRooms()
            setScreen('select')
          })()}
        />
      )}

      {screen === 'select' && student && character && (
        <LevelSelect
          student={student} character={character} progress={progress}
          teacherOpen={teacherOpen} rooms={rooms}
          onPlay={(l) => { startLevel(l) }}
          // 那一條寫的是哪一場，按下去就進哪一場——它上面就寫著「加入」，
          // 按了卻跳到一份清單會讓人以為按錯了。要挑別場就按上面那顆「一起玩」。
          onRoom={() => {
            const top = rooms.find((r) => r.mine) ?? rooms[0]
            // 私人房要打密碼，帶去清單那一頁打
            if (!top || (top.locked && !top.mine)) { setScreen('rooms'); return }
            void joinRoom(top.id)
          }}
          onRooms={() => setScreen('rooms')}
          onVersus={() => setScreen('versus')}
          onCamp={() => setScreen('camp')}
          onSettings={() => setScreen('settings')}
          onShop={() => setScreen('shop')}
          onCharacter={() => setScreen('character')}
          onBoard={() => setScreen('board')}
          onProfile={() => setScreen('profile')}
        />
      )}

      {screen === 'camp' && student && (
        <Camp
          student={student} stat={stat} progress={progress}
          onBack={() => setScreen('select')}
          onChanged={() => {
            void repo.loadWordStats(student.id).then((st) => setStat(WordStat.fromEntries(st))).catch(() => {})
            void repo.loadCharacter(student.id).then(setCharacter).catch(() => {})
          }}
        />
      )}

      {screen === 'versus' && student && (
        <Versus
          myRate={myRate()}
          onStart={startVersus}
          onGhost={startGhost}
          onLive={(m) => void startLive(m)}
          onBack={() => setScreen('select')}
        />
      )}

      {screen === 'settings' && student && (
        <Settings
          student={student}
          onChanged={(s) => { setStudent(s); void enter(s) }}
          onBack={() => setScreen('select')}
          onLogout={() => void logout()}
          medalsUrl={PARK_URL && character?.time ? PARK_URL + '#passport/' + PARK_FACILITY : undefined}
        />
      )}

      {screen === 'play' && playing && student && character && (
        <GameHost
          game={playing.game} level={playing.level} session={playing.session}
          studentId={student.id} job={character.job}
          color={legionOf(character.equipped).usesColor ? colorOf(character.equipped).suffix : ''}
          legion={legionOf(character.equipped).id}
          // 真人對戰不用道具：道具是金幣買的，拿來打同學就變成花錢買贏
          items={playing.live ? {} : character.items}
          opponent={playing.opponent}
          raid={playing.raid}
          // 寵物只上單人守塔：團戰、對戰是多人同步的，先不放（評估文件一之二）
          pets={playing.game === towerDefense && !playing.raid && !playing.opponent ? pets : undefined}
          nextQuestion={nextQuestion}
          onFinish={(o) => void finish(o)}
          onLeave={() => void leave()}
          onUseItem={(id) => void useItem(id)}
        />
      )}

      {screen === 'play' && settling && <Settling error={settling.error} onRetry={() => retryRef.current?.()} />}

      {screen === 'result' && result && (
        <Result
          result={result.r} bonus={{ coins: result.coins, exp: result.exp }} time={result.time}
          unlocked={result.unlocked}
          raid={result.raid}
          onRetry={() => {
            if (!playing) return
            if (playing.level) startLevel(playing.level)
            else setScreen(playing.raid ? 'rooms' : 'versus')
          }}
          onBack={() => setScreen('select')}
        />
      )}

      {screen === 'teacher' && staff && (
        <Teacher
          staff={staff}
          onAdmin={() => setScreen('admin')}
          onClaimAdmin={async () => {
            await repo.claimFirstAdmin()
            // 認領完要重新讀一次自己，不然畫面上還是「不是管理員」
            setStaff(await repo.currentStaff())
          }}
          onBack={() => setScreen(student ? 'select' : 'login')}
          onLogout={() => void logout()}
        />
      )}

      {screen === 'admin' && staff?.isAdmin && (
        <Admin onBack={() => setScreen('teacher')} />
      )}
    </>
  )
}

/**
 * 「結算中」。
 *
 * 打完一關到結算畫面出現之間要打好幾趟後端。遊戲那一刻已經停了，畫面定在
 * 最後一格——沒有這一層的話，小朋友按掉最後一隻怪看到的就是一個當掉的畫面
 * （返回鍵還能按，因為那顆在容器上，更像當掉）。
 *
 * 失敗時不自己重試：網路不好的時候自動重試只會讓他繼續盯著同一個畫面。
 * 直接告訴他發生什麼事，按鈕交給他。
 */
function Settling({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  return (
    <div className="confirm settling" role="status" aria-live="polite">
      <div className="confirm-box panel">
        {error === null ? (
          <>
            <h2>結算中…</h2>
            <p>正在算這一場的星星和金幣。</p>
            <div className="dots"><i /><i /><i /></div>
          </>
        ) : (
          <>
            <h2>結算沒成功</h2>
            <p>{error}<br />答題紀錄還在，按一下重試就好。</p>
            <div className="confirm-btns">
              <button className="btn" onClick={onRetry}>重試</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
