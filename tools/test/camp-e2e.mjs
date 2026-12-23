/**
 * 錯字訓練營（2026-12-23）：本機模式（沒接資料庫）塞幾天的答題紀錄，看訓練營首頁、圖鑑、練一輪、結算。
 *   node tools/test/camp-e2e.mjs [url] [寬x高]
 */
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
const BASE = process.argv[2] || 'http://localhost:5173/'
const [W, H] = (process.argv[3] || '1280x720').split('x').map(Number)
const OUT = process.env.SHOT || '/tmp/camp/'
const words = JSON.parse(readFileSync('data/words2000.json', 'utf8')).words
const id = (w) => words.find((x) => x.word === w).id
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })
const page = await b.newPage({ viewport: { width: W, height: H } })
const errs = []
page.on('pageerror', (e) => errs.push(e.message))
page.on('response', (r) => { if (r.status() >= 400) errs.push(r.status() + ' ' + r.url()) })
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.locator('.start-btn').click({ force: true }); await page.getByRole('button', { name: '第一次來' }).click()
await page.fill('#cls', 'TEST1'); await page.fill('#lid', 'cp' + Date.now().toString().slice(-6))
await page.fill('#pw', 'abc123'); await page.fill('#nick', '訓練')
await page.locator('form button[type=submit]').click()
await page.waitForSelector('.jobs .job')
await page.locator('.jobs .job').nth(0).click(); await page.locator('.avatars .av').nth(2).click()
await page.locator('button.btn.big').click(); await page.waitForTimeout(2500)
// 塞紀錄：三天前起，動物＋天氣字答對（練熟），幾個字答錯
await page.evaluate(({ plan }) => {
  const sid = JSON.parse(localStorage.getItem('gep.v1.session'))
  const key = 'gep.v1.events.' + (typeof sid === 'string' ? sid : sid.id)
  const ev = []; let ord = 0
  const day = 86400_000, t0 = Date.now() - 3 * day
  for (const [w, skill, seq] of plan) [...seq].forEach((c, d) => {
    if (c === '.') return
    ev.push({ studentId: key.split('.').pop(), wordId: w, skill, correct: c === 'o', ms: 1500, combo: 0, gameId: 'tower-defense', levelId: 'td-01', sessionId: 's' + d, ord: ord++, at: t0 + d * day + ord })
  })
  localStorage.setItem(key, JSON.stringify(ev))
  localStorage.setItem(key.replace('.events.', '.progress.'), JSON.stringify([{ levelId: 'td-01', stars: 3, bestCorrect: 10, clearedAt: Date.now() }]))
}, { plan: [
  ...['cat', 'dog', 'bird', 'fish', 'rabbit', 'lion', 'tiger', 'bear', 'pig', 'duck'].map((w) => [id(w), 'recognize', 'ooo.']),
  ...['sun', 'rainbow', 'rain', 'cloudy'].map((w) => [id(w), 'listen', 'ooo.']),
  ...['hat', 'umbrella'].map((w) => [id(w), 'recognize', 'ooo.']),
  [id('cat'), 'listen', 'ooo.'], [id('cat'), 'spell', 'ooo.'],
  ...['apple', 'banana', 'milk', 'egg', 'snow', 'wind', 'monkey', 'zebra'].map((w) => [id(w), 'recognize', 'xo.o']),
  ...['pencil', 'eraser', 'ruler'].map((w) => [id(w), 'listen', 'x..o']),
  ...['book', 'desk'].map((w) => [id(w), 'spell', 'x...']),
] })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForSelector('.screen.wm')
await page.screenshot({ path: OUT + `map-${W}.png` })
await page.getByRole('button', { name: '訓練營' }).click()
await page.waitForSelector('.cp-modes')
await page.waitForTimeout(800)
await page.screenshot({ path: OUT + `home-${W}.png`, fullPage: false })
const cards = await page.locator('.cp-mode').evaluateAll((a) => a.map((x) => x.innerText.replace(/\n/g, ' ') + (x.disabled ? '（灰）' : '')))
console.log(cards.join(' | '))
// 圖鑑：動物
await page.locator('.cp-sp', { hasText: '毛毛獸' }).click()
await page.waitForSelector('.cp-detail'); await page.waitForTimeout(500)
await page.screenshot({ path: OUT + `spirit-${W}.png` })
await page.locator('.kr-back').click()
// 雲朵靈
await page.locator('.cp-sp', { hasText: '雲朵靈' }).click(); await page.waitForTimeout(500)
await page.screenshot({ path: OUT + `spirit2-${W}.png` })
await page.locator('.kr-back').click()
// 練一輪：今天推薦
await page.locator('.cp-mode.m-today').click()
let n = 0, shot = new Set()
while (n < 40) {
  if (await page.locator('.cp-res').count()) break
  const sk = await page.locator('.cp-q').getAttribute('class').catch(() => null)
  if (!sk) { await page.waitForTimeout(300); n++; continue }
  const k = sk.match(/s-(\w+)/)[1]
  if (!shot.has(k)) { shot.add(k); await page.screenshot({ path: OUT + `q-${k}-${W}.png` }) }
  if (await page.locator('.cp-fix .btn').count()) { await page.screenshot({ path: OUT + `wrong-${W}.png` }); await page.locator('.cp-fix .btn').click(); n++; continue }
  if (k === 'spell') {
    for (let t = 0; t < 30; t++) {
      const tiles = page.locator('.cp-tile:not(.used)')
      if (!(await tiles.count()) || await page.locator('.cp-good, .cp-fix').count()) break
      await tiles.nth(t % (await tiles.count())).click({ force: true }).catch(() => {})
      await page.waitForTimeout(60)
    }
  } else {
    await page.locator('.cp-opt').nth(n % 4).click()
  }
  await page.waitForTimeout(1100); n++
}
await page.waitForSelector('.cp-res'); await page.waitForTimeout(400)
await page.screenshot({ path: OUT + `result-${W}.png`, fullPage: true })
console.log('結算：', (await page.locator('.cp-res').first().innerText()).replace(/\n/g, ' '))
console.log(errs.length ? '錯誤：' + errs.join(' / ') : '沒有錯誤')
await b.close()
