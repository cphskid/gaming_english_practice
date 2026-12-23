import type { OwnedPet } from '@/data/pets'
import type { CampRow } from '@/core/camp'
import type {
  AdminClassRow, AnswerEvent, Character, ClassRoom, LevelProgress, Mode, Move, Staff, Student,
  TeacherRow, WordStatEntry, Skill,
} from '@/core/types'

/**
 * 唯一知道資料存在哪裡的介面。core 只認這份契約，不知道 Supabase 存在。
 * 換資料庫＝換一個實作，不動其他任何地方。
 */
export interface Repository {
  /**
   * 同學的樂園時空旅人（頭像，2026-10-12）。只回自己和同一個樂園班的人；
   * 本地版和還沒裝樂園的資料庫沒有這個，回空的就照舊畫像素頭像。
   */
  classLooks?(ids: string[]): Promise<Record<string, Record<string, string | null>>>

  // -------------------------------------------------------------- 學生帳號
  /**
   * 註冊。班級代碼同時是邀請碼：沒有一組有效而且開放加入的代碼就註冊不了。
   *
   * 學生刻意不走 email 註冊。Supabase 的帳號一定綁 email，每註冊一個就寄一封
   * 確認信，而內建寄信額度小到一整班同時註冊就會被擋（實測連五個就 429）。
   */
  register(loginId: string, password: string, nickname: string, classCode: string): Promise<Student>

  /**
   * 登入。**失敗不丟例外，回 error 字串**——後端要在密碼打錯時記下次數，
   * 而在 Postgres 裡丟例外會把同一筆交易的 update 一起回滾，鎖定就永遠不會生效。
   */
  login(loginId: string, password: string): Promise<{ student: Student | null; error: string | null }>

  /** 這台裝置上次是誰。沒有就回 null（要去登入）。 */
  currentStudent(): Promise<Student | null>
  logout(): Promise<void>
  /**
   * 樂園准不准這個學生進來玩（park_can_enter）。設施維修中、班上沒開放、還沒加入班級都會被擋，
   * reason 是給小朋友看的一句話。樂園還沒裝到資料庫、或網路出錯時一律放行——
   * 寧可多放一個人進來，也不要整班在上課時被一個檢查卡在門外。
   */
  canEnter(facility: string): Promise<{ ok: boolean; reason?: string }>
  /**
   * 樂園的遊玩紀錄（park_playlog.sql）：進場拿一個編號，玩的時候送心跳，離開時收尾。
   * 老師後台靠它看「最後在玩什麼、玩多久」。沒裝、出錯、本機模式都回 null／false，遊戲照玩。
   */
  playStart(facility: string, place: string, label: string): Promise<number | null>
  playBeat(id: number, end: boolean): Promise<boolean>
  /** 這一趟補記：裝置、讀取時間，或發生的事（例如 'battle:td-01' 開打、'win:td-01' 打贏） */
  playNote(id: number, note: { device?: string; loadMs?: number; mark?: string }): Promise<void>

  setPassword(oldPassword: string, newPassword: string): Promise<void>
  /** 回傳實際存下來的暱稱 */
  setNickname(nickname: string): Promise<string>
  /** 換班或第一次加入班級。角色與進度完全不動。 */
  joinClass(classCode: string): Promise<string>

  // -------------------------------------------------------------- 角色與進度
  loadCharacter(studentId: string): Promise<Character>
  saveCharacter(c: Character): Promise<void>

  /** 創角：選頭像。職業走 saveCharacter。 */
  setAvatar(avatar: string): Promise<void>

  /**
   * 買東西。**只送品項 id**——價格、等級門檻、餘額全部由後端查。
   * 前端說「這個賣一塊」是不算數的。回傳買完之後的角色，畫面直接用。
   */
  /** name 只是給樂園帳本寫「買了什麼」用的，價格與能不能買都是資料庫查 */
  buyItem(itemId: string, name?: string): Promise<{ coins: number; items: Record<string, number> }>

  /** 穿脫裝飾品。回傳穿好之後的清單。 */
  equipItem(itemId: string, on: boolean): Promise<string[]>

  /**
   * 用掉一個消耗品。回傳用完之後的背包。
   *
   * 多帶「用在哪一場、哪一關」是給成就用的：背包只存剩幾個，用完歸零，
   * 事後完全看不出來他用過什麼（「空手過關」「道具三味」就是靠這個）。
   */
  consumeItem(itemId: string, sessionId?: string, levelId?: string): Promise<Record<string, number>>

  /**
   * 班內排行榜。**排名由後端算**，而且只回暱稱、分數和外觀——
   * 角色存檔本身別人是讀不到的（RLS 擋住），要比分數就得走這支。
   * 老師傳班級代碼可以看任何一班，學生不用傳，看的就是自己那一班。
   */
  classLeaderboard(classCode?: string): Promise<LeaderRow[]>

  loadProgress(studentId: string): Promise<LevelProgress[]>

  /**
   * 打完一關。
   *
   * **星星與答對數由伺服器算，這裡只送「哪一關、哪一場、守住了沒、城堡剩幾成」。**
   * 星星會上排行榜，排行榜一出現就值得作弊了，所以不能讓前端說「我三顆星」。
   * 伺服器自己去數那一場的答題事件，回傳算出來的結果——畫面顯示的是它回的那份。
   */
  saveResult(r: LevelResult): Promise<SavedResult>

  /**
   * 寫入答題事件。整個系統的地基：金幣、經驗、星星、排行榜、老師報表
   * 全都是從這裡算出來的。
   *
   * 接了 Supabase 之後這是一支 RPC，由資料庫從事件算出金幣與經驗，
   * **客戶端不能直接寫 coins 欄位**——小朋友真的會找漏洞。
   */
  appendEvents(events: AnswerEvent[]): Promise<void>
  loadEvents(studentId: string): Promise<AnswerEvent[]>

  /**
   * 掌握度。本地版是把事件跑一遍算出來的；接了後端之後改成直接讀資料庫算好的
   * 那張表，不然一個學生一年好幾萬列，每次登入都撈回來跑一遍，學校的平板會卡住。
   */
  loadWordStats(studentId: string): Promise<WordStatEntry[]>

  /** 錯字訓練營：每個字每種題型的練熟進度（supabase/guardian_camp.sql camp_state） */
  campState(studentId: string): Promise<CampRow[]>
  /** 訓練營練完一輪：每天第一輪給時光幣。coins＝這次拿到多少（今天拿過就是 0） */
  campFinish(sessionId: string): Promise<{ coins: number }>
  /** 寵物上戰場：寵物島的夥伴（supabase/guardian_pets.sql）。本機版看 localStorage td-test-pets（測試用） */
  guardianPets(): Promise<OwnedPet[]>

  // -------------------------------------------------------------- 老師
  /** 老師與管理員用真的 email 登入，跟學生走不同的路。 */
  /** 老師或家長自己註冊開班帳號。adult＝勾了「我是老師或家長，年滿 18 歲」。 */
  staffSignUp(email: string, password: string, displayName: string, adult: boolean): Promise<Staff>
  staffLogin(email: string, password: string): Promise<Staff>
  currentStaff(): Promise<Staff | null>
  staffLogout(): Promise<void>

  listClasses(): Promise<ClassRoom[]>
  createClass(code: string, name: string): Promise<ClassRoom>
  /** 開關「可不可以加入」。班級代碼就是邀請碼，上課時開、註冊完關。 */
  setClassOpen(code: string, open: boolean): Promise<boolean>
  /** 代碼流出去了就換一組。班上的人會跟著走，不會被踢掉。 */
  regenerateClassCode(code: string): Promise<string>

  /** 老師報表用：整個班的事件 */
  loadClassEvents(classCode: string): Promise<AnswerEvent[]>
  /** 班上每個人的概況 */
  loadClassRoster(classCode: string): Promise<ClassRosterRow[]>
  /** 老師・家長細節頁：每人每關、每個錯過的字（樂園班級名單）。沒裝 SQL 或本機版回 null。 */
  loadClassDetail(classCode: string): Promise<ClassDetail | null>
  addStudent(classCode: string, loginId: string, password: string, nickname: string): Promise<void>
  removeStudent(studentId: string): Promise<void>
  /** 忘記密碼。順便解鎖，因為忘記的人通常已經試到被鎖住了。 */
  resetStudentPassword(studentId: string, password: string): Promise<void>
  /** 老師幫學生改暱稱（亂取的名字）。不受一週一次限制，也不佔學生自己那一次。 */
  setStudentNickname(studentId: string, nickname: string): Promise<string>

  /** 老師額外開放的關卡 */
  loadTeacherOpen(classCode: string): Promise<string[]>
  setTeacherOpen(classCode: string, levelIds: string[]): Promise<void>

  // -------------------------------------------------------------- 房間（魔王團戰）
  /**
   * 開一場魔王團戰（2026-09-25 起房間只剩這一種）。
   *
   * **沒有房間代碼。** 房間掛在班級上，同班的人在選關畫面就看得到現在開著哪幾場，
   * 按一下就進去。私人房才要四位數密碼（防故意跑進來搗亂的），清單上掛鎖頭。
   *
   * 老師傳 classCode（開在他的班、排最前面、沒有房主）；學生不傳，
   * 開在自己班上、開完直接算他進來了，一個人同時只能開一場。
   * rate＝他每分鐘大概答對幾題，開打時拿來算魔王的血。
   */
  openRaid(bossId: string, pass: string | null, classCode?: string, rate?: number, familiar?: number): Promise<string>
  /** 房主請某個人離開。只在還沒開打時；被請出去的人這一場不能再進來。 */
  kickFromRoom(roomId: string, studentId: string): Promise<void>
  /** 人到齊了，大家一起開始。老師或開這一場的學生才按得動。 */
  startRoom(roomId: string): Promise<void>
  /** 收掉這一場。收掉之後就從班上的清單消失了。 */
  closeRoom(roomId: string): Promise<void>

  /**
   * 加入班上的某一場，回傳房間 id。不指定就進老師那場，沒有老師的場就進最新的一場。
   * 開打之後、被請出去、密碼不對、滿六個人都進不去（已經在名單上的人不受影響）。
   */
  joinRoom(roomId?: string, pass?: string, rate?: number, familiar?: number): Promise<string>
  /** 離開。開這一場的人離開就等於收掉，不然會留下一個沒人按得了開始的房間。 */
  leaveRoom(roomId: string): Promise<void>
  /** 班上現在開著哪幾場。老師開的排最前面。老師要傳班級代碼，學生不用。 */
  roomList(classCode?: string): Promise<RoomBrief[]>
  /**
   * 某一場現在長什麼樣。等待室與老師的面板都是問這一支，每幾秒一次。
   * 順便當心跳：關掉分頁的人 here 會變成 false。已經收掉的場回 null。
   */
  roomState(roomId: string): Promise<RoomState | null>
  /** 我開打了，這是我這一場的 Session.id。分數之後從答題事件算，靠它對起來。 */
  roomPlaying(roomId: string, sessionId: string): Promise<void>
  roomFinished(roomId: string): Promise<void>
  /** 魔王團戰打的時候每 0.4 秒一次：放上我的新動作、拿回大家的（見 net/raid.ts） */
  raidSync(roomId: string, base: number, moves: unknown[], mark: number,
    from: number[], left: boolean): Promise<RaidSyncResult>
  /**
   * 打完回報。兩個人都說贏伺服器才認（見 schema.sql 的 raid_result），
   * 還沒認的話過兩秒再叫一次（重複叫沒關係）。
   */
  raidResult(roomId: string, won: boolean, dealt: number, correct: number,
    sessionId: string): Promise<RaidResult>
  /** 誰打倒過哪幾隻魔王、各幾次（魔王 id → 次數）。不給 id 是自己。 */
  raidKills(studentId?: string): Promise<Record<string, number>>

  // -------------------------------------------------------------- 管理員
  /** 還沒有任何管理員的時候，第一個呼叫的人就是管理員。之後永遠拒絕。 */
  claimFirstAdmin(): Promise<void>
  /**
   * 直接幫老師開好帳號。**不寄確認信**——Supabase 的寄信額度是一小時兩封，
   * 幾位老師同一個下午一起註冊就會有人卡在收不到信，而且不知道自己在等什麼。
   *
   * 已經自己註冊過、卻因為不在名單上而進不去的人很常見，那種情況不會再開一個
   * 帳號，直接把他設成老師，密碼還是他自己那組（`created` 會是 false）。
   */
  createTeacher(email: string, password: string, displayName: string): Promise<AddedTeacher>

  /** 指定某個 email 可以成為老師。對方自己註冊、自己設密碼（會收到確認信）。 */
  inviteTeacher(email: string): Promise<string>
  /** 整間學校的班級，含各班是誰在帶。老師只看得到自己的班，管理員看得到全部。 */
  listAllClasses(): Promise<AdminClassRow[]>
  /**
   * 把一個班交給另一位老師。班級代碼、學生、進度都不動——
   * 學生是掛在班級代碼上的，不是掛在老師身上。
   */
  setClassOwner(code: string, userId: string): Promise<void>
  /**
   * 暱稱禁用字。比對前伺服器會去掉空白符號、全形轉半形，所以存的是正規化過的樣子。
   * whole＝只擋「整個暱稱就是這個字」，給 ass 這種當子字串會誤殺 class 的短字用。
   */
  listBannedWords(): Promise<{ word: string; whole: boolean }[]>
  addBannedWord(word: string, whole: boolean): Promise<string>
  removeBannedWord(word: string): Promise<void>
  /** 已經在用、但現在會被禁用字擋下來的暱稱 */
  listFlaggedNicknames(): Promise<{ studentId: string; nickname: string; classCode: string | null; className: string | null }[]>
  /** 這套系統有沒有管理員。沒有的話老師後台要讓人認領，不然誰都進不去。 */
  hasAdmin(): Promise<boolean>

  // -------------------------------------------------------------- 成就
  /**
   * 我的徽章牆。**沒拿到的也會回**，畫面要畫得出灰色剪影和「還差多少」。
   * 誰拿到什麼是伺服器說了算，前端只負責畫。
   */
  loadAchievements(): Promise<AchievementRow[]>

  /**
   * 重算一次成就，回傳「這一次新解開或升階的」：一次性徽章是 'id'，
   * 分階徽章是 'id:階'（'hundred:3'＝萬題升到金）。用 parseUnlock() 拆。
   *
   * 打完一場、開個人檔案、開機各叫一次。**重算而不是答對時加一**：
   * 規則改了、資料補了，下一次重算就自己對了；少算一次也不會永久漏掉。
   */
  refreshAchievements(): Promise<string[]>

  /**
   * 全班每一格、每一階有幾個人拿到。不傳就是自己班；老師傳班級代碼。
   * 只有人數，沒有名字。
   */
  classBadgeCounts(classCode?: string): Promise<BadgeCount[]>

  /**
   * 本週之星：排行榜最上面那一排，每格比不一樣的東西、一個人最多上一格。
   * **後端算**（class_weekly_stars），規則寫在那支函式上面。
   */
  classWeeklyStars(classCode?: string): Promise<WeeklyStar[]>

  /** 別在名字旁邊的徽章，最多三個。只能別自己拿到的。 */
  setPinned(ids: string[]): Promise<string[]>
  /** 選稱號。傳空字串＝不掛。回傳實際掛上的稱號文字。 */
  setTitle(achievementId: string): Promise<string>
  /** 檔案給不給同學看 */
  setPublicProfile(open: boolean): Promise<boolean>

  /**
   * 看同學的檔案。**一定要走這支**：別人的角色存檔讀不到（RLS 擋著），
   * 而且對方可以把檔案關起來。
   */
  publicProfile(studentId: string): Promise<PublicProfile>

  /**
   * 記一場兵推。打電腦也記（有些成就要算），但勝場只認同學。
   * 同一場重送不會變成兩筆。
   */
  recordVersusMatch(m: VersusMatchInput): Promise<void>

  /**
   * 同班可以挑戰的分身：每個同學最近一場有錄下來的兵推。不含自己。
   * 只有摘要，答題串要挑了才用 loadGhost 抓。
   */
  listGhosts(): Promise<GhostRow[]>
  /** 某個同學最近一場的答題串。不同班、或是還沒打過，回 null。 */
  loadGhost(studentId: string): Promise<Ghost | null>

  // ------------------------------------------------------------ 真人即時對戰
  /**
   * 對戰頁每一秒半叫一次：報到（班上同學才看得到我在線上）、排隊（seeking）、
   * 湊對，順便帶回誰在邀我、班上誰在對戰頁。配到了 match 就不是 null。
   */
  livePoll(seeking: boolean, rate: number): Promise<LiveLobby>
  /** 邀一個同學。null＝收回邀請。 */
  liveInvite(to: string | null): Promise<boolean>
  /** 接受邀請。邀請過期、對方已經跟別人打了，回 null。 */
  liveAccept(from: string): Promise<LiveMatchInfo | null>
  /** 打的時候每半秒一次：放上我的新動作、拿回對方的（見 net/live.ts） */
  liveSync(matchId: string, base: number, moves: unknown[], mark: number,
    theirFrom: number, left: boolean): Promise<LiveSyncResult>
  /** 老師：班上真人對戰出不出聽音題 */
  setClassLiveListen(code: string, on: boolean): Promise<boolean>

  listTeachers(): Promise<TeacherRow[]>
  /** 管理員調整某個開班帳號最多幾個班、每班最多幾個人。 */
  setTeacherLimits(userId: string, maxClasses: number, maxStudents: number): Promise<void>
  listInvites(): Promise<{ email: string; used: boolean }[]>
  setTeacherActive(userId: string, active: boolean): Promise<void>

  // ---------------------------------------------------------------- 回報問題
  /** 學生或老師回報一則問題。班級、暱稱、身分由伺服器補，前端只送內容與畫面資訊。 */
  submitFeedback(kind: FeedbackKind, message: string, screen: string, context: Record<string, unknown>): Promise<void>
  /**
   * 讀回報。status 不給就是全部；hidden=true 只看被刪掉（隱藏）的，管理員救回用。
   * 管理員看全部；老師只看得到自己帶的班的學生回報（伺服器過濾）。
   */
  listFeedback(status?: FeedbackStatus, hidden?: boolean): Promise<FeedbackRow[]>
  /** 管理員：刪除＝隱藏，hidden=false 救回來 */
  hideFeedback(id: number, hidden: boolean): Promise<void>
  /** 管理員：改分類 */
  triageFeedback(id: number, status: FeedbackStatus, note: string): Promise<void>
  /** 管理員：寫一句給回報的人看的話（空字串＝收回） */
  replyFeedback(id: number, reply: string): Promise<void>
  /** 自己回報過的，處理到哪了 */
  myFeedback(): Promise<MyFeedbackRow[]>
  /** 打開「我的回報」＝都看過了，紅點消掉 */
  seenMyFeedback(): Promise<void>
}

export type FeedbackKind = 'bug' | 'confusing' | 'idea'
/** new 還沒看；bug／request／unclear（留給 Chuck）；fixed、dup、wontfix 是處理完的 */
export type FeedbackStatus = 'new' | 'bug' | 'request' | 'unclear' | 'fixed' | 'dup' | 'wontfix'
export interface FeedbackRow {
  id: number
  createdAt: string
  who: string
  role: 'student' | 'teacher' | 'admin'
  classCode: string | null
  kind: FeedbackKind
  message: string
  screen: string | null
  context: Record<string, unknown>
  status: FeedbackStatus
  note: string | null
  reply: string | null
}

export interface MyFeedbackRow {
  id: number
  createdAt: string
  kind: FeedbackKind
  message: string
  status: FeedbackStatus
  reply: string | null
  /** 分類或回覆最後一次變動；比 seenAt 新就亮紅點 */
  updatedAt: string | null
  seenAt: string | null
}

export interface ClassDetail {
  kids: { id: string; nickname: string }[]
  /** 每人每關：s 學生、l 關卡、plays 打了幾場、n 答幾題、ok 答對幾題 */
  levels: { s: string; l: string; stars: number; cleared: string | null; plays: number; n: number; ok: number; last: string | null }[]
  /** 沒有關卡的玩法（對戰、團戰） */
  games: { s: string; g: string; plays: number; n: number; ok: number; last: string }[]
  /** 每人每個字每種題型，只列錯過的 */
  words: { s: string; w: number; k: Skill; n: number; bad: number; last: string }[]
  /** 每人每種題型總共答幾題、答對幾題（舊版函式沒有這欄） */
  skills?: { s: string; k: Skill; n: number; ok: number }[]
}

export interface ClassRosterRow {
  studentId: string
  nickname: string
  coins: number
  exp: number
  stars: number
  answers: number
}

export interface LeaderRow {
  /** 點進去看他的徽章牆要用 */
  studentId: string
  nickname: string
  coins: number
  exp: number
  stars: number
  avatar: string
  /** 身上的裝飾品，畫頭像外框用 */
  equipped: string[]
  /** 這一列是不是自己。把自己那一行標出來，找起來才快 */
  me: boolean
  /** 稱號，解成就拿到的 */
  title: string
  /** 拿到幾個徽章 */
  badges: number
  /** 別在名字旁邊的，連同階級 */
  pins: Pin[]
  /** 他的檔案讓不讓我點進去看 */
  viewable: boolean
}

/** 班上開著的一場，清單上那一列。 */
export interface RoomBrief {
  id: string
  /** 打哪一隻魔王（data/bosses.ts） */
  bossId: string
  /** 私人房（要密碼） */
  locked: boolean
  /** 名單上幾個人（最多六個） */
  members: number
  mode: Mode | 'raid'
  status: 'lobby' | 'playing'
  /** 開這一場的人。老師開的是空字串。 */
  hostName: string
  /** 老師開的那場要一眼認得出來，不然小朋友會跑去跟同學那場。 */
  byTeacher: boolean
  /** 我已經在這一場裡了 */
  mine: boolean
  /** 現在有幾個人在線上 */
  here: number
  /** 裡面有幾位還沒跟我一起打完過團戰（「新隊友」）。本地版沒有。 */
  fresh?: number
}

/** 現在這一場。房間只管「誰在、什麼時候一起開始」，分數不存在這裡。 */
export interface RoomState {
  id: string
  classCode: string
  bossId: string
  locked: boolean
  /** 密碼。只有房主和老師拿得到，讓他告訴要找的人。 */
  pass: string | null
  /** 開打那一刻定的亂數種子 */
  seed: number | null
  noListen: boolean
  /** 開打之後的座位 */
  seats: RaidSeat[]
  mode: Mode | 'raid'
  /** lobby＝在等人，playing＝開打了。收掉的場讀不到，所以不會有 done。 */
  status: 'lobby' | 'playing' | 'done'
  startedAt: number | null
  byTeacher: boolean
  /** 這一場是我作主的：老師看自己班的每一場，學生看自己開的那場。 */
  mine: boolean
  members: RoomMember[]
}

export interface RoomMember {
  studentId: string
  nickname: string
  /** 開這一場的人 */
  host: boolean
  /** 團隊模式才有 */
  team: string | null
  avatar: string
  equipped: string[]
  finished: boolean
  /** 最近還有在回報。關掉分頁的人會變成 false，老師才看得出誰不在了。 */
  here: boolean
  me: boolean
  /** 每分鐘大概答對幾題 */
  rate: number
  /** 這隻魔王的字他認得幾成（0~1），沒回報是 null */
  familiar: number | null
  /** 還沒跟我一起打完過團戰（「新隊友」）。本地版沒有。 */
  fresh?: boolean
}

export interface RaidSeat {
  seat: number
  studentId: string
  nickname: string
  rate: number
  avatar: string
  equipped: string[]
  me: boolean
}

export interface RaidSyncResult {
  /** 伺服器上我有幾筆 */
  mine: number
  /** 我被判斷線了 */
  gone: boolean
  /** 每個座位從我給的 from 開始的動作（還沒解開）、送到第幾格、出局時凍住的格數 */
  seats: { moves: unknown[]; mark: number; final: number | null }[]
}

export interface RaidResult {
  /** 打倒魔王伺服器認了沒 */
  confirmed: boolean
  /** 我打倒這隻魔王幾次了 */
  kills: number
  /** 這一場是我第一次打倒它（外框就是這一場拿到的） */
  first: boolean
}

export interface AddedTeacher {
  email: string
  /** true 代表帳號是這次開的；false 代表本來就有，只是設成老師 */
  created: boolean
}

export interface LevelResult {
  levelId: string
  /** 這一場的 id（Session.id），伺服器靠它數這一場答對幾題 */
  sessionId: string
  /** 守住了嗎。城堡有沒有破不重跑一場算不出來，所以這件事還是信前端，
   *  但答對的題數不到這一關的下限就不算數（見 schema.sql 的 save_progress）。 */
  win: boolean
  /** 城堡剩幾成血，0~1。只影響第三顆星。 */
  survival: number
}

export interface SavedResult {
  progress: LevelProgress
  /** 首次通關獎金。也是伺服器發的，畫面上的數字要跟著它，不要自己算一份。 */
  bonusCoins: number
}

/** 徽章牆上的一格。unlockedAt 是 null 就是還沒拿到。 */
export interface AchievementRow {
  id: string
  category: string
  /** epoch 毫秒 */
  unlockedAt: number | null
  /** 第幾階（1＝銅 … 5＝鑽石）。一次性徽章拿到是 1，沒拿到是 0。 */
  tier: number
  /** 升到現在這一階的時間，epoch 毫秒 */
  tierAt: number | null
  /** 分階徽章現在的數字，「還差多少」用 */
  value: number
  /** 「全部」那一階現在是多少（題庫幾個字、幾關） */
  goalAll: number
}

/** 別在名字旁邊的一個。第一個是主徽章。 */
export interface Pin { id: string; tier: number }

/** 全班有幾個人拿到某一格的某一階 */
export interface BadgeCount { id: string; tier: number; holders: number; classSize: number }

/**
 * 本週之星的一格。
 *   most     value＝本週有效答對
 *   improve  value＝比上週同一段時間多答對幾題，extra＝上週幾題
 *   rare     value＝全班幾人有，extra＝'徽章id:階'
 *   raid     value＝本週打贏魔王的總傷害，extra＝贏了幾場
 *   mystery  extra＝這週比什麼（spell／listen／days），value＝題數或天數
 */
export type WeeklySlot = 'most' | 'improve' | 'rare' | 'raid' | 'mystery'
export interface WeeklyStar {
  slot: WeeklySlot
  studentId: string
  nickname: string
  avatar: string
  equipped: string[]
  value: number
  extra: string
  me: boolean
  viewable: boolean
}

/** 同學的個人檔案。只有看得到的東西，沒有登入帳號也沒有答題明細。 */
export interface PublicProfile {
  nickname: string
  avatar: string
  equipped: string[]
  title: string
  /** 別在名字旁邊的三個 */
  pinned: string[]
  /** 拿到的徽章 id，照拿到的先後 */
  badges: string[]
  /** 每一格到第幾階 */
  tiers: Record<string, number>
  stars: number
  level: number
}

/** 一場兵推的結果。欄位跟資料庫的 versus_matches 一樣。 */
export interface VersusMatchInput {
  sessionId: string
  /**
   * 打電腦是 'cpu'、打同學的分身是 'ghost'。**勝場只認 'student'**（真人即時對戰），
   * 不然贏電腦就能刷戰績；分身也先不算，免得一直挑同一個弱的同學刷。
   */
  opponentKind: 'cpu' | 'ghost' | 'student'
  opponentName: string
  /** 打分身時，分身是誰 */
  opponentStudent?: string
  /** 真人即時對戰那一場的編號。opponentKind 是 'student' 時伺服器靠它確認真的有這一場。 */
  liveMatch?: string
  /** 這一場自己做過的事。存起來就是別人挑戰你時的分身。 */
  moves: Move[]
  won: boolean
  /** 前線最後推到哪，0＝自己城牆、1＝對方城牆 */
  front: number
  /** 整場最落後的時候。逆轉勝要用。 */
  lowestFront: number
  /** 用過哪幾條兵種線 */
  linesUsed: string[]
  /** 這一場推出過的最高兵階 */
  topTier: number
}

/** 選對手那一頁的一列：一個可以挑戰的同學分身。 */
/** 配好的一場真人對戰，照「我」的角度 */
export interface LiveMatchInfo {
  id: string
  /** 第一位永遠在戰場左邊（見 games/tug-of-war/lockstep.ts） */
  seat: 1 | 2
  foe: string
  foeName: string
  foeAvatar: string
  foeLegion: string
  /** 對方每分鐘大概答對幾題。他斷線、又沒有分身的時候，電腦照這個速度接手。 */
  foeRate: number
  /** 這一班的真人對戰不出聽音題（老師沒打開） */
  noListen: boolean
  how: 'random' | 'invite'
}

export interface LivePerson {
  id: string
  nickname: string
  avatar: string
  /** 正在跟別人打 */
  busy?: boolean
  /** 還沒跟我真人對戰過。本地版沒有。 */
  fresh?: boolean
}

export interface LiveLobby {
  match: LiveMatchInfo | null
  /** 我正在邀誰（20 秒內） */
  inviting: string | null
  /** 誰正在邀我 */
  invites: LivePerson[]
  /** 班上現在在對戰頁的同學 */
  online: LivePerson[]
}

export interface LiveSyncResult {
  /** 伺服器上我有幾筆。比我送的少，就是中間漏了，下次從這裡重送。 */
  mine: number
  /** 對方從 theirFrom 開始的動作，還沒解開（見 lockstep.ts 的 unpackLive） */
  theirs: unknown[]
  theirMark: number
  theirLeft: boolean
}

export interface GhostRow {
  studentId: string
  nickname: string
  avatar: string
  /** 那一場穿的軍團（品項 id，王國軍是空字串） */
  legion: string
  /** 那一場打完的時間，epoch 毫秒 */
  endedAt: number
  /** 那一場答對幾題。讓挑戰的人大概知道對方多快 */
  correct: number
}

/** 挑下去之後抓回來的那一整場 */
export interface Ghost {
  studentId: string
  nickname: string
  legion: string
  moves: Move[]
}
