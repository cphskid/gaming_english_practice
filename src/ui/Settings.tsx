import { useState } from 'react'
import type { Student } from '@/core/types'
import { repo } from '@/net'
import { audio } from '@/audio'
import { ui } from './park-ui'
import { fxMode, setFxMode } from '@/core/fx'

/**
 * 學生自己的設定：聲音、改密碼、改暱稱、換班。
 * （職業和頭像 2026-09-25 搬去「我的角色」了——放在這裡 Chuck 的女兒根本沒發現。）
 *
 * 改密碼要先打對舊的，免得別人拿到一台沒鎖的平板就把密碼換掉。
 * 暱稱一週只能改一次，不然一定有人整節課都在改名字玩。
 */
export function Settings({
  student, onChanged, onBack, onLogout, medalsUrl,
}: {
  student: Student
  /** 樂園模式才有：守護的勳章收在樂園護照（2026-10-31 遊戲自己的徽章牆入口拿掉了），這是直接翻到守護頁的網址 */
  medalsUrl?: string
  onChanged: (s: Student) => void
  onBack: () => void
  onLogout: () => void
}) {
  const [oldPw, setOldPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [nickname, setNickname] = useState(student.nickname)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // 音樂開關記在這台裝置上，跟帳號無關——同一個孩子換一台就是另一個環境。
  const [music, setMusic] = useState(audio.isMusicOn)
  // 畫面特效也記在這台裝置，跟樂園齒輪裡的「畫面特效」是同一個開關
  const [calmFx, setCalmFx] = useState(fxMode() === 'calm')

  async function run(what: () => Promise<string>) {
    setBusy(true); setError(null); setNote(null)
    try {
      setNote(await what())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setBusy(false)
  }

  return (
    <div className="screen wide kr">
      <div className="kr-top">
        <img className="kr-badge" src={ui('gear')} alt="" />
        <h2>我的設定</h2>
        <span className="kr-sub">{student.nickname}</span>
        <span className="spacer" />
        <button className="kr-back" onClick={onLogout}>登出</button>
        <button className="kr-back" onClick={onBack}>回遊戲</button>
      </div>
      <div className="kr-body">
      {error && <p className="error">{error}</p>}
      {note && <p className="note">{note}</p>}

      {medalsUrl && (
        <div className="form panel">
          <h2>我的勳章</h2>
          <p className="hint">守護異世界拿到的勳章都收在樂園的護照裡，跟其他島的勳章放在一起。</p>
          <a className="btn" href={medalsUrl}>打開護照的守護異世界頁</a>
        </div>
      )}

      <div className="form panel">
        <h2>聲音</h2>
        <label className="switch">
          <input type="checkbox" checked={music}
            onChange={(e) => { setMusic(e.target.checked); audio.unlock(); audio.setMusicEnabled(e.target.checked) }} />
          <span>對戰時播放音樂</span>
        </label>
        <p className="hint">
          只有兵推對戰那三分鐘會有音樂，關卡裡不會。在教室裡覺得吵就關掉，答對答錯的音效不受影響。
        </p>
      </div>

      <div className="form panel">
        <h2>畫面特效</h2>
        <label className="switch">
          <input type="checkbox" checked={calmFx}
            onChange={(e) => { setCalmFx(e.target.checked); setFxMode(e.target.checked ? 'calm' : 'full') }} />
          <span>輕柔模式</span>
        </label>
        <p className="hint">
          打開以後，打倒怪物時畫面不會震、不會閃，也沒有慢動作；打中的手感和音效還在。看了會頭暈就打開，樂園那邊也會一起換。
        </p>
      </div>

      <form className="form panel" onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          await repo.setPassword(oldPw, newPw)
          setOldPw(''); setNewPw('')
          return '密碼改好了，下次登入用新的'
        })
      }}>
        <h2>換密碼</h2>
        <div>
          <label htmlFor="op">現在的密碼</label>
          <input id="op" type="password" value={oldPw} autoComplete="current-password"
            onChange={(e) => setOldPw(e.target.value)} />
        </div>
        <div>
          <label htmlFor="np">新的密碼</label>
          <input id="np" type="password" value={newPw} autoComplete="new-password"
            onChange={(e) => setNewPw(e.target.value)} placeholder="6 個以上的英文或數字" />
        </div>
        <button className="btn" type="submit"
          disabled={busy || oldPw.length < 6 || newPw.length < 6}>換密碼</button>
      </form>

      <form className="form panel" onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          const next = await repo.setNickname(nickname)
          onChanged({ ...student, nickname: next })
          return '暱稱改成「' + next + '」了'
        })
      }}>
        <h2>換暱稱</h2>
        <div>
          <label htmlFor="nn">排行榜上顯示的名字</label>
          <input id="nn" value={nickname} maxLength={16}
            onChange={(e) => setNickname(e.target.value)} />
        </div>
        <p className="lede left small">一週只能改一次，而且同一班裡不能跟別人一樣。</p>
        <button className="btn" type="submit"
          disabled={busy || nickname.trim() === student.nickname || !nickname.trim()}>
          換暱稱
        </button>
      </form>

      <form className="form panel" onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          const next = await repo.joinClass(code)
          onChanged({ ...student, classCode: next })
          setCode('')
          return '加入 ' + next + ' 了，你的角色和進度都還在'
        })
      }}>
        <h2>換班級</h2>
        <div>
          <label htmlFor="cc">新的班級代碼</label>
          <input id="cc" value={code} maxLength={12}
            onChange={(e) => setCode(e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase())}
            placeholder={student.classCode ?? '還沒加入任何班級'} />
        </div>
        <p className="lede left small">
          換班不會弄丟你的角色、金幣和進度，只是換一個排行榜比。
        </p>
        <button className="btn" type="submit" disabled={busy || code.trim().length < 3}>
          換班
        </button>
      </form>
      </div>
    </div>
  )
}
