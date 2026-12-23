/**
 * 寵物上戰場（2026-12-24，Chuck「開工吧」；設計見評估文件「一之二」）。
 *
 * 從樂園寵物島的「夥伴們」挑一隻帶進守塔，一場只帶一隻。寵物跟塔一樣花這一場的水晶部署、
 * 只在答對時出手；寵物島長大（幼年→少年→成年）＝戰場能力 1～3 級。
 * 寵物算進兵力，所以數值要用平衡測試量（tools/test/job-balance.mjs --pets），
 * 目標是每一章「每分鐘要答對幾題」只少 0～0.5 題，十七章難度不用重算。
 *
 * 第一批五隻，一種角色一隻；其他 12 隻下一批。沒有這五隻的孩子由露米代打（學習型）。
 */
export type PetRole = 'guard' | 'air' | 'fire' | 'supply' | 'learn'

export const ROLE_NAME: Record<PetRole, string> = {
  guard: '守衛', air: '空中', fire: '火力', supply: '後勤', learn: '學習',
}

export interface PetSpec {
  role: PetRole
  name: string
  /** 能力名稱與一句話說明（戰場上、挑寵物時給孩子看） */
  skill: string
  desc: string
  /** 部署要幾顆水晶 */
  cost: number
  /** 下面這些都是 1～3 級各一個值 */
  range?: number[]
  damage?: number[]
  /** 守衛：血量、纏住時剩幾成速度、倒下幾秒後爬起來 */
  hp?: number[]
  slow?: number[]
  respawn?: number
  /** 空中：打蝙蝠的倍率 */
  batMul?: number
  /** 火力：同一條路前後幾 px 內的怪一起燒、燒到的吃幾成 */
  line?: number
  lineShare?: number
  /** 後勤：每一波開打時挖出幾顆水晶 */
  dig?: number[]
  /** 學習：答對幾題集滿能量、祝福幾題 */
  need?: number[]
  blessN?: number
}

export const PETS: Record<string, PetSpec> = {
  bear: {
    role: 'guard', name: '臺灣黑熊', skill: '熊熊擋路', cost: 25,
    desc: '擺在路上任何地方，把怪擋住、讓牠們走很慢；被打倒會自己爬起來',
    hp: [90, 120, 150], slow: [0.3, 0.25, 0.2], respawn: 6,
  },
  magpie: {
    role: 'air', name: '臺灣藍鵲', skill: '藍鵲空襲', cost: 50,
    desc: '答對時跟塔一起打，射程最大；打蝙蝠特別痛',
    range: [180, 190, 200], damage: [5, 6, 7], batMul: 2,
  },
  dragon: {
    role: 'fire', name: '小火龍', skill: '火焰吐息', cost: 50,
    desc: '答對時噴一條火，同一條路前後的怪都會燒到',
    range: [150, 158, 166], damage: [5, 6, 7], line: 80, lineShare: 0.35,
  },
  pangolin: {
    role: 'supply', name: '穿山甲', skill: '挖水晶', cost: 20,
    desc: '不打怪，每一波開打時挖出水晶給你蓋塔',
    dig: [12, 15, 18],
  },
  unicorn: {
    role: 'learn', name: '小獨角獸', skill: '彩虹祝福', cost: 0,
    desc: '答對集能量，集滿點一下牠：接下來 3 題，有一個錯的怪會變暗、點不下去',
    need: [8, 7, 6], blessN: 3,
  },
}

/** 沒有第一批寵物時的代打：露米，能力跟小獨角獸一樣、固定 1 級 */
export const LUMI: PetSpec = { ...PETS.unicorn, name: '露米', skill: '精靈祝福' }

/** 寵物島的夥伴（supabase/guardian_pets.sql） */
export interface OwnedPet { id: number; species: string; name: string; stage: 1 | 2 | 3; resting: boolean }
