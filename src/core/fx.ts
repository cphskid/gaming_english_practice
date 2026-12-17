/**
 * 畫面特效強度：標準／輕柔（2026-12-17 Chuck 照「打擊感評估」建議，doc https://claude.ai/artifact/Ec1sXE8bebgLdysmVGCRvp ）
 *
 * 跟樂園 js/fx.js 同一套規則、讀同一個 localStorage（park:fx）：在樂園齒輪或這裡「我的設定」改，兩邊都一樣。
 *
 * 對孩子的安全上限（寫死在這裡，遊戲想加大也會被夾住）：
 *   全畫面閃光 ≤ 0.3、每秒最多 3 次（光敏指引）；畫面震 ≤ 6px（手機直拿畫面小再縮）、≤ 0.25 秒；
 *   慢動作只給最後一擊／打倒魔王，≤ 0.6 秒；頓幀 ≤ 0.08 秒。答錯不加料由各遊戲自己守。
 * 輕柔：關掉畫面震、全畫面閃、慢動作、手機震動，火花減半；頓幀、敵人閃白、音效照留
 *   （教室電腦常開「減少動態效果」，不能變成完全沒手感）。
 * 沒選過：照裝置的「減少動態效果」；開場 3 秒量到每格超過 25 毫秒（低階手機）就這次先用輕柔，不記下來。
 */
export type FxMode = 'full' | 'calm'
const KEY = 'park:fx'
export const LIMIT = { flash: 0.3, flashPerSec: 3, shakePx: 6, shakeSec: 0.25, slowSec: 0.6, stopSec: 0.08 }

let auto: FxMode | null = null
const reduced = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } }

/** 孩子自己選過的；沒選過是 null */
export function fxPref(): FxMode | null {
  try { const v = localStorage.getItem(KEY); return v === 'full' || v === 'calm' ? v : null } catch { return null }
}
export function fxMode(): FxMode { return fxPref() ?? auto ?? (reduced() ? 'calm' : 'full') }
export const fxCalm = () => fxMode() === 'calm'
export function setFxMode(m: FxMode) {
  try { localStorage.setItem(KEY, m) } catch { /* 無痕：只管這次 */ }
  auto = null
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
export const fx = {
  /** 畫面震的幅度（螢幕上的 px）：輕柔＝0；畫面越窄震越小 */
  shake(px: number, w = innerWidth) { return fxCalm() ? 0 : Math.min(LIMIT.shakePx, px) * clamp(w / 900, 0.5, 1) },
  shakeSec(s: number) { return fxCalm() ? 0 : Math.min(LIMIT.shakeSec, s) },
  /** 全畫面閃光：可以用的透明度（0＝這次不閃） */
  flash(alpha: number) {
    if (fxCalm()) return 0
    const now = performance.now()
    flashes = flashes.filter((t) => now - t < 1000)
    if (flashes.length >= LIMIT.flashPerSec) return 0
    flashes.push(now)
    return Math.min(LIMIT.flash, alpha)
  },
  slow(s: number) { return fxCalm() ? 0 : Math.min(LIMIT.slowSec, s) },
  /** 頓幀（輕柔也留） */
  stop(s: number) { return Math.min(LIMIT.stopSec, s) },
  parts(n: number) { return fxCalm() ? Math.ceil(n / 2) : n },
  buzz(p: number | number[]) {
    if (fxCalm()) return
    try { navigator.vibrate?.(p) } catch { /* 不支援 */ }
  },
  /** 量開場順不順：每格呼叫 tick(真實秒數)。跳過頭 0.5 秒，接著 3 秒平均每格超過 25 毫秒、又沒自己選過，就這次改輕柔。 */
  meter() {
    let t = 0, n = 0, done = false
    return (dt: number) => {
      if (done) return
      t += dt
      if (t < 0.5) return
      n++
      if (t >= 3.5) {
        done = true
        if ((t - 0.5) / n > 0.025 && !fxPref() && !auto) auto = 'calm'
      }
    }
  },
}
let flashes: number[] = []
