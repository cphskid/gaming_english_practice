/**
 * 寵物上戰場（2026-12-24，Chuck「開工吧」；設計見評估文件「一之二」）。
 *
 * 從樂園寵物島的「夥伴們」挑一隻帶進守塔，一場只帶一隻。寵物跟塔一樣花這一場的水晶部署、
 * 只在答對時出手；寵物島長大（幼年→少年→成年）＝戰場能力 1～3 級。
 * 寵物算進兵力，所以數值要用平衡測試量（tools/test/job-balance.mjs --pets），
 * 目標是每一章「每分鐘要答對幾題」只少 0～0.5 題，十七章難度不用重算。
 *
 * 第一批五隻（12/24）、第二批其餘 12 隻（12/25），17 隻都能上場。沒有寵物的孩子由露米代打（學習型）。
 */
export type PetRole = 'guard' | 'air' | 'fire' | 'control' | 'supply' | 'learn'

/** 選夥伴畫面的分類（照評估文件的六種角色），順序就是畫面上的順序 */
export const ROLE_ORDER: PetRole[] = ['guard', 'air', 'fire', 'control', 'supply', 'learn']
export const ROLE_NAME: Record<PetRole, string> = {
  guard: '守衛', air: '空中', fire: '火力', control: '控場', supply: '後勤', learn: '學習',
}
export const ROLE_DESC: Record<PetRole, string> = {
  guard: '擺在路上擋怪',
  air: '射程大，飛過去打',
  fire: '答對時一起打怪',
  control: '讓怪變慢、迷路、定住',
  supply: '不打怪，幫你拿水晶、顧城堡',
  learn: '幫你答題',
}

/**
 * 每隻寵物在戰場上「怎麼出手」。同一個角色裡再分各自的小變化：
 *   block 擋路／push 擋路＋答對把怪頂回去／chase 擋路＋自己跑去擋最前面那隻
 *   swoop 飛過去啄／glide 飛過去啄＋開戰中可以換一次位置
 *   breath 噴一條火／strike 撲過去重擊（打魔王特別痛）／throw 丟果子會濺到旁邊
 *   slip 滑倒變慢／lost 迷路往回走／pounce 撲住定住
 *   dig 每波挖水晶／pick 答對多撿水晶／heal 士兵更快站起來／shell 擋下漏掉的怪
 *   bless 彩虹祝福／echo 聽音題慢慢再念一次
 */
export type PetAbility =
  | 'block' | 'push' | 'chase' | 'swoop' | 'glide' | 'breath' | 'strike' | 'throw'
  | 'slip' | 'lost' | 'pounce' | 'dig' | 'pick' | 'heal' | 'shell' | 'bless' | 'echo'

export interface PetSpec {
  role: PetRole
  ability: PetAbility
  name: string
  /** 能力名稱與一句話說明（戰場上、挑寵物時給孩子看） */
  skill: string
  desc: string
  /** 部署要幾顆水晶 */
  cost: number
  /** 站哪裡：path 路上、side 路旁空地、castle 城堡旁（自動站好） */
  home: 'path' | 'side' | 'castle'
  /** 下面這些都是 1～3 級各一個值 */
  range?: number[]
  damage?: number[]
  /** 守衛：血量、纏住時剩幾成速度、倒下幾秒後爬起來 */
  hp?: number[]
  slow?: number[]
  respawn?: number
  /** 梅花鹿：答對時把纏住的怪頂回去幾 px */
  push?: number[]
  /** 小狗：跑多快（px/秒） */
  run?: number[]
  /** 空中：打蝙蝠的倍率 */
  batMul?: number
  /** 小火龍：同一條路前後幾 px 內的怪一起燒、燒到的吃幾成 */
  line?: number
  lineShare?: number
  /** 石虎：打魔王的倍率 */
  bossMul?: number
  /** 獼猴：濺到旁邊幾 px、吃幾成、最多幾隻 */
  splash?: number
  splashShare?: number
  splashMax?: number
  /** 控場：效果幾秒；水獺滑倒剩幾成速度 */
  secs?: number[]
  chillF?: number[]
  /** 後勤：每一波挖幾顆／答對多撿幾顆／士兵爬起來的時間剩幾成／一場擋下幾隻 */
  dig?: number[]
  pick?: number[]
  heal?: number[]
  saves?: number[]
  /** 學習：答對幾題集滿能量、祝福幾題 */
  need?: number[]
  blessN?: number
}

/**
 * 數值都跑過 tools/test/job-balance.mjs --pets（成年 3 級、最強的情況）：
 * 每一隻讓十七章「每分鐘要答對幾題」平均只少 0～1 題。
 */
export const PETS: Record<string, PetSpec> = {
  // ---- 守衛
  bear: {
    role: 'guard', ability: 'block', home: 'path', name: '臺灣黑熊', skill: '熊熊擋路', cost: 25,
    desc: '擺在路上任何地方，把怪擋住、讓牠們走很慢；被打倒會自己爬起來',
    hp: [90, 120, 150], slow: [0.3, 0.25, 0.2], respawn: 6,
  },
  deer: {
    role: 'guard', ability: 'push', home: 'path', name: '梅花鹿', skill: '鹿角頂回去', cost: 30,
    desc: '擺在路上擋怪；每答對一題，用鹿角把擋住的怪頂回去一段',
    hp: [70, 90, 110], slow: [0.45, 0.4, 0.35], respawn: 6, push: [28, 34, 40],
  },
  puppy: {
    role: 'guard', ability: 'chase', home: 'path', name: '小狗', skill: '衝過去擋', cost: 30,
    desc: '擺在路上；開戰後會自己跑去擋住這條路最前面的那隻怪',
    hp: [50, 65, 80], slow: [0.45, 0.4, 0.35], respawn: 6, run: [80, 90, 100],
  },
  // ---- 空中
  magpie: {
    role: 'air', ability: 'swoop', home: 'side', name: '臺灣藍鵲', skill: '藍鵲空襲', cost: 50,
    desc: '答對時飛過去啄怪，射程最大；打蝙蝠特別痛',
    range: [180, 190, 200], damage: [5, 6, 7], batMul: 2,
  },
  'flying-squirrel': {
    role: 'air', ability: 'glide', home: 'side', name: '白面鼯鼠', skill: '滑翔突襲', cost: 40,
    desc: '答對時滑翔過去打；開戰中每一波可以點牠，換一次位置',
    range: [150, 160, 170], damage: [5, 6, 7],
  },
  // ---- 火力
  dragon: {
    role: 'fire', ability: 'breath', home: 'side', name: '小火龍', skill: '火焰吐息', cost: 50,
    desc: '答對時噴一條火，同一條路前後的怪都會燒到',
    range: [150, 158, 166], damage: [5, 6, 7], line: 80, lineShare: 0.35,
  },
  'leopard-cat': {
    role: 'fire', ability: 'strike', home: 'side', name: '石虎', skill: '石虎猛撲', cost: 45,
    desc: '答對時撲過去咬一口，單打最痛；打魔王再加倍',
    range: [140, 148, 156], damage: [7, 8, 9], bossMul: 2,
  },
  macaque: {
    role: 'fire', ability: 'throw', home: 'side', name: '臺灣獼猴', skill: '丟果子', cost: 45,
    desc: '答對時丟果子，打到的旁邊也會濺到',
    range: [160, 168, 176], damage: [4, 5, 6], splash: 60, splashShare: 0.5, splashMax: 2,
  },
  // ---- 控場
  otter: {
    role: 'control', ability: 'slip', home: 'side', name: '歐亞水獺', skill: '潑水滑倒', cost: 35,
    desc: '答對時潑水，打到的怪滑倒、走很慢一陣子',
    range: [160, 170, 180], secs: [2, 2.5, 3], chillF: [0.55, 0.5, 0.45],
  },
  'leaf-butterfly': {
    role: 'control', ability: 'lost', home: 'side', name: '枯葉蝶', skill: '枯葉迷路', cost: 35,
    desc: '答對時用枯葉偽裝騙怪，打到的怪迷路、往回走一小段',
    range: [150, 160, 170], secs: [0.8, 1, 1.2],
  },
  kitten: {
    role: 'control', ability: 'pounce', home: 'side', name: '小貓', skill: '貓咪撲撲', cost: 35,
    desc: '答對時撲過去，把打到的怪定住不能動',
    range: [140, 148, 156], secs: [0.8, 1, 1.2],
  },
  // ---- 後勤
  pangolin: {
    role: 'supply', ability: 'dig', home: 'side', name: '穿山甲', skill: '挖水晶', cost: 20,
    desc: '不打怪，每一波開打時挖出水晶給你蓋塔',
    dig: [12, 15, 18],
  },
  hamster: {
    role: 'supply', ability: 'pick', home: 'side', name: '黃金鼠', skill: '撿水晶', cost: 25,
    desc: '不打怪，每答對一題多撿水晶',
    pick: [1, 1, 2],
  },
  'ant-princess': {
    role: 'supply', ability: 'heal', home: 'side', name: '小蟻公主', skill: '螞蟻救護隊', cost: 20,
    desc: '不打怪，派小螞蟻幫軍營倒下的士兵更快站起來',
    heal: [0.6, 0.5, 0.4],
  },
  'sea-turtle': {
    role: 'supply', ability: 'shell', home: 'castle', name: '綠蠵龜', skill: '龜殼守城', cost: 40,
    desc: '守在城堡前，每場第一隻走到城門的怪用龜殼擋下來，城堡不扣血',
    saves: [1, 1, 1],
  },
  // ---- 學習
  owl: {
    role: 'learn', ability: 'echo', home: 'castle', name: '領角鴞', skill: '貓頭鷹慢慢念', cost: 0,
    desc: '聽音題會再慢慢念一次給你聽；聽音幽靈來的時候先叫一聲提醒',
  },
  unicorn: {
    role: 'learn', ability: 'bless', home: 'castle', name: '小獨角獸', skill: '彩虹祝福', cost: 0,
    desc: '答對集能量，集滿點一下牠：接下來 3 題，有一個錯的怪會變暗、點不下去',
    need: [8, 7, 6], blessN: 3,
  },
}

/** 沒有寵物時的代打：露米，能力跟小獨角獸一樣、固定 1 級 */
export const LUMI: PetSpec = { ...PETS.unicorn, name: '露米', skill: '精靈祝福' }

/**
 * 點心加成（寵物島烤點心爐的點心，吃了 2～4 小時有效）：這一場能力變強 2 成。
 * 數值大的變大（傷害、血、水晶、秒數…），「剩幾成速度」「士兵爬起來剩幾成時間」這種越小越強的變小。
 */
export const SNACK = 1.2
export const BUFF_NAME: Record<string, string> = { run: '跑得快', jump: '跳得高', swim: '游得快', happy: '心情超好' }

/** 寵物島的夥伴（supabase/guardian_pets.sql） */
export interface OwnedPet {
  id: number; species: string; name: string; stage: 1 | 2 | 3; resting: boolean
  /** 吃了點心的能力（run/jump/swim/happy）與到什麼時候；沒有或過期是 null */
  buff?: string | null; buffUntil?: string | null
}
