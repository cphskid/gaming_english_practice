/**
 * 寵物上戰場（2026-12-24）：本機模式塞幾隻寵物（td-test-pets），寵物圖指到測試站（td-test-petart），
 * 打第 2 關：派出寵物、開戰、答題，看寵物有沒有出手、有沒有錯誤。
 *   node tools/test/pet-e2e.mjs [url] [寬x高] [species]
 */
import { chromium } from 'playwright'
const BASE = process.argv[2] || 'http://localhost:5173/'
const [W, H] = (process.argv[3] || '1280x720').split('x').map(Number)
const SPECIES = process.argv[4] || 'magpie'
const OUT = process.env.SHOT || '/tmp/camp/'
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })
const page = await b.newPage({ viewport: { width: W, height: H } })
const errs = []
page.on('pageerror', (e) => errs.push(e.message))
page.on('response', (r) => { if (r.status() >= 400) errs.push(r.status() + ' ' + r.url()) })
await page.goto(BASE, { waitUntil: 'networkidle' })
await page.locator('.start-btn').click({ force: true }); await page.getByRole('button', { name: '第一次來' }).click()
await page.fill('#cls', 'TEST1'); await page.fill('#lid', 'pt' + Date.now().toString().slice(-6))
await page.fill('#pw', 'abc123'); await page.fill('#nick', '寵物')
await page.locator('form button[type=submit]').click()
await page.waitForSelector('.jobs .job')
await page.locator('.jobs .job').nth(0).click(); await page.locator('.avatars .av').nth(2).click()
await page.locator('button.btn.big').click(); await page.waitForTimeout(2500)
await page.evaluate((sp) => {
  const sid = JSON.parse(localStorage.getItem('gep.v1.session'))
  const id = typeof sid === 'string' ? sid : sid.id
  localStorage.setItem('gep.v1.progress.' + id, JSON.stringify([{ levelId: 'td-01', stars: 3, bestCorrect: 10, clearedAt: Date.now() }]))
  localStorage.setItem('td-test-pets', JSON.stringify([
    { id: 11, species: sp, name: '小' + sp, stage: 2, resting: false },
    { id: 12, species: sp === 'bear' ? 'magpie' : 'bear', name: '阿熊', stage: 1, resting: false },
    { id: 13, species: 'otter', name: '水獺', stage: 1, resting: false, buff: 'swim', buffUntil: new Date(Date.now() + 40 * 60000).toISOString() },
    { id: 14, species: 'owl', name: '咕咕', stage: 3, resting: false },
    { id: 15, species: 'sea-turtle', name: '龜龜', stage: 2, resting: false },
    { id: 16, species: 'leopard-cat', name: '石虎', stage: 2, resting: false },
    { id: 17, species: 'hamster', name: '黃金鼠', stage: 1, resting: false },
  ]))
  localStorage.setItem('td-test-petart', 'https://timepark.ciyulab.com/dev/')
  localStorage.setItem('td-pet', '11')
  localStorage.setItem('td-seen-story', JSON.stringify(['td-02:before', 'td-02:after']))
}, SPECIES)
await page.reload({ waitUntil: 'networkidle' }); await page.waitForSelector('.screen.wm')
await page.locator('.wm-stop').nth(1).click({ force: true }); await page.waitForTimeout(400); await page.locator('.wm-story').click({ timeout: 1500 }).catch(() => {}); await page.waitForTimeout(400); await page.screenshot({ path: OUT + 'pet-map-' + W + '.png' }); await page.locator('.lvgo').click()
await page.waitForSelector('.td-cv'); await page.waitForTimeout(2500)
await page.locator('.td-story-skip').click({ timeout: 1500 }).catch(() => {})
await page.waitForTimeout(500)
const td = () => page.evaluate(() => { const t = window.__td; const p = t.pet(); return p && { sp: p.species, placed: p.placed, x: p.x, y: p.y, energy: p.energy, bless: p.bless, lv: p.lv, cr: t.S.crystals } })
console.log('開場', await td())
await page.screenshot({ path: OUT + `pet-${SPECIES}-0-${W}.png` })
if (process.env.PICK) {
  await page.locator('.td-pet-sw').click({ force: true }); await page.waitForTimeout(600)
  await page.screenshot({ path: OUT + `pet-pick-${W}.png` })
  await page.locator('.td-pp-x').click({ force: true }); await page.waitForTimeout(200)
}
// 引導：蓋一座塔之後寵物卡發亮、有小對話框；點卡片後能擺的地方發亮
await page.evaluate(() => { const t = window.__td; for (let i = 0; i < t.SLOTS.length && !t.S.towers.length; i++) t.tapSlot(i) })
await page.waitForTimeout(300)
console.log('提示', await page.locator('.td-pet-tip').textContent().catch(() => '（沒有）'))
await page.screenshot({ path: OUT + `pet-${SPECIES}-tip-${W}.png` })
if (await page.locator('.td-pet.ready').count()) {
  await page.locator('.td-pet-go').click({ force: true })
  await page.waitForTimeout(300)
  await page.screenshot({ path: OUT + `pet-${SPECIES}-spots-${W}.png` })
  await page.locator('.td-pet-go').click({ force: true }) // 取消，下面用程式擺
}
// 派出：學習型開場就站好；其他型找一個合法的點
const ok = await page.evaluate(() => {
  const t = window.__td; const p = t.pet()
  if (p.spec.role === 'learn') return true
  // 先蓋一座箭塔，再找擺放點
  for (let i = 0; i < t.SLOTS.length && !t.S.towers.length; i++) t.tapSlot(i)
  const s0 = t.SLOTS[0]
  for (let r = 50; r < 400; r += 12) for (let a = 0; a < 6.28; a += 0.4) {
    const x = s0.x + Math.cos(a) * r, y = s0.y + Math.sin(a) * r
    if (t.placePetAt(x, y)) return true
  }
  return false
})
console.log('派出', ok, await td())
await page.waitForTimeout(400)
await page.screenshot({ path: OUT + `pet-${SPECIES}-1-${W}.png` })
await page.evaluate(() => { const t = window.__td; for (let i = 0; i < t.SLOTS.length; i++) t.tapSlot(i); t.startWave() })
// 出手特效：等怪走進寵物射程，直接打一發，連拍幾張
let shots = 0
for (let k = 0; k < 80 && shots < 2; k++) {
  await page.waitForTimeout(150)
  const hit = await page.evaluate(() => {
    const t = window.__td; const p = t.pet()
    if (t.S.phase === 'build') { t.startWave(); return false }
    if (!p.spec.range) return false
    const e = t.S.enemies.find((e) => e.entered && Math.hypot(p.x - e.x, p.y - 30 - (e.y - 22)) < p.spec.range[p.lv - 1] - 10)
    if (!e) return false
    t.volley(e); t.petAfterCorrect(e); return true
  })
  if (hit) {
    shots++
    for (const ms of [40, 90, 160, 280]) { await page.waitForTimeout(ms === 40 ? 40 : 50); await page.screenshot({ path: OUT + `pet-${SPECIES}-hit${shots}-${ms}-${W}.png` }) }
  }
}
// 一直答對（點目標），學習型集滿就放
for (let k = 0; k < 60; k++) {
  await page.waitForTimeout(350)
  const r = await page.evaluate(() => {
    const t = window.__td
    if (t.S.phase === 'build') { t.startWave(); return 'build' }
    if (t.S.phase === 'done') return 'done'
    const p = t.pet()
    if (p.spec.ability === 'bless' && p.energy >= p.spec.need[p.lv - 1]) t.petCast()
    // 等有怪走進寵物射程，就把那隻當題目答對，才看得到寵物出手
    const inR = p.placed && p.spec.range && t.S.enemies.find((e) => e.entered && Math.hypot(p.x - e.x, p.y - 30 - (e.y - 22)) < p.spec.range[p.lv - 1] - 10)
    if (inR) { t.S.target = inR; t.tapEnemy(inR) }
    else if (t.S.target && (!p.spec.range || t.S.enemies.filter((e) => e.entered).length > 3)) t.tapEnemy(t.S.target)
    return t.S.phase
  })
  if (k === 12 || k === 20) for (const ms of [60, 140, 260]) {
    await page.waitForTimeout(ms === 60 ? 60 : ms - (ms === 140 ? 60 : 140))
    await page.screenshot({ path: OUT + `pet-${SPECIES}-fx${k}-${ms}-${W}.png` })
  }
  if (r === 'done') break
}
console.log('結束', await td().catch(() => null))
await page.screenshot({ path: OUT + `pet-${SPECIES}-3-${W}.png` })
console.log(errs.length ? '錯誤：' + errs.join(' / ') : '沒有錯誤')
await b.close()
