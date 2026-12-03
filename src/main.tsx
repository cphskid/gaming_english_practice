import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './ui/App'
import { watchErrors } from './ui/Feedback'
import './ui/styles.css'
import { noSelect } from './ui/noselect'
import { PARK_URL } from './net'

// 回報問題時附上最近的錯誤訊息，所以一開始就要開始記
watchErrors()

noSelect() // 遊戲畫面不能長按／右鍵反白（樂園介面設計原則）

// 樂園全站聖誕煙火（12/24～1/6，樂園 js/fireworks.js）：選關大地圖右上角偶爾放一發小的，關卡裡不放；關卡卡片、更多選單開著也不放
if (PARK_URL) {
  const fw = document.createElement('script')
  fw.src = `${PARK_URL}js/fireworks.js`
  fw.dataset.mini = '.screen.wm'
  fw.dataset.block = '.wm-card, .wm-morepop'
  document.head.appendChild(fw)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
