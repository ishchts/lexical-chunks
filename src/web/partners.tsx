import { useEffect, useState, useSyncExternalStore } from 'react'
import { englishLevels, type EnglishLevel } from '../shared/calls.js'
import { CallClient } from './call-client.js'

export function Partners({ sessionExpired, speechLock }: { sessionExpired: () => void; speechLock: (locked: boolean) => void }) {
  const [client] = useState(() => new CallClient(sessionExpired))
  const data = useSyncExternalStore(client.subscribe, client.getSnapshot)
  const [open, setOpen] = useState(false)
  const [nickname, setNickname] = useState('')
  const [level, setLevel] = useState<EnglishLevel>('A1')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [saving, setSaving] = useState(false)
  const call = data.state?.call
  const busy = data.microphoneBusy || saving
  const profileLocked = !!(data.state?.ready || call || data.state?.occupiedElsewhere)
  const complete = !!(data.profile.nickname && data.profile.englishLevel)

  useEffect(() => { void client.start(); return () => client.stop() }, [client])
  useEffect(() => { setNickname(data.profile.nickname ?? ''); setLevel(data.profile.englishLevel ?? 'A1') }, [data.profile])
  const lockedSpeech = !!call && call.phase !== 'ringing'
  useEffect(() => { speechLock(lockedSpeech); return () => speechLock(false) }, [lockedSpeech, speechLock])
  useEffect(() => {
    const timer = setTimeout(() => client.search(query, filter), 200)
    return () => clearTimeout(timer)
  }, [client, query, filter])

  return <section aria-label="Разговорная практика" className="mb-5 border-y border-stone-200 py-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button className="secondary text-sm" type="button" aria-expanded={open} aria-controls="partners-panel" onClick={() => setOpen(value => !value)}>
        Партнёры {open ? '↑' : '↓'}
      </button>
      {data.enabled && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={data.state?.ready ?? false}
          disabled={!complete || !data.connected || !!call || busy || data.state?.occupiedElsewhere}
          onChange={event => client.ready(event.target.checked)} />
        Готов общаться
      </label>}
    </div>
    {data.loading && open && <p role="status" className="mt-3 text-sm">Загружаем партнёров…</p>}
    {!data.loading && !data.enabled && <p className="mt-3 text-sm text-stone-600">Звонки пока недоступны.</p>}
    {data.enabled && !data.connected && <p role="status" className="mt-3 text-sm text-stone-600">Подключаем общение…</p>}
    {data.state?.occupiedElsewhere && <p role="status" className="mt-3 text-sm">Общение открыто в другой вкладке или на другом устройстве.</p>}
    {data.error && <p role="alert" className="mt-3 text-sm text-red-800">{data.error}</p>}
    {data.notice && <p role="status" className="mt-3 text-sm text-stone-700">{data.notice}</p>}
    {data.microphoneBusy && <div className="mt-3 flex flex-wrap items-center gap-2">
      <p role="status" className="text-sm">Ожидаем разрешение на микрофон…</p>
      <button className="secondary text-sm" type="button" onClick={() => client.end()}>Отменить</button>
    </div>}
    {call && <div className="mt-3 rounded-xl border border-green-200 bg-green-50 p-4" aria-label="Текущий звонок">
      <p className="font-medium" role="status">
        {call.phase === 'ringing' ? call.caller ? 'Вызываем' : 'Входящий вызов от' : call.phase === 'connecting' ? 'Соединяем с' : call.phase === 'recovering' ? 'Восстанавливаем связь с' : 'Разговор с'}{' '}
        <span>{call.partner.nickname}</span> <span className="text-sm font-normal">· {call.partner.englishLevel}</span>
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {call.phase === 'ringing' ? <>
          {!call.caller && <button className="primary text-sm" type="button" disabled={busy || !data.connected} onClick={() => void client.accept()}>Принять</button>}
          <button className="secondary text-sm" type="button" onClick={() => client.decline()}>{call.caller ? 'Отменить' : 'Отклонить'}</button>
        </> : <>
          <button className="secondary text-sm" type="button" aria-pressed={data.muted} onClick={() => client.mute()}>{data.muted ? 'Включить микрофон' : 'Выключить микрофон'}</button>
          <button className="primary text-sm" type="button" onClick={() => client.end()}>Завершить</button>
        </>}
        <button className="secondary text-sm" type="button" onClick={() => void client.block(call.partner.id, true)}>Заблокировать</button>
        {data.soundBlocked && <button className="primary text-sm" type="button" onClick={() => void client.play()}>Включить звук</button>}
      </div>
      {lockedSpeech && <p className="mt-3 text-xs text-stone-600">Озвучивание карточек недоступно во время звонка.</p>}
    </div>}
    <div id="partners-panel" hidden={!open} className="mt-4 space-y-5">
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault(); setSaving(true)
        void client.saveProfile({ nickname, englishLevel: level }).finally(() => setSaving(false))
      }}>
        <h2 className="font-medium">Ваш профиль для общения</h2>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
          <label className="grid gap-1 text-sm">Никнейм
            <input className="min-h-11 min-w-0 rounded-md border border-stone-300 bg-white px-3" required minLength={3} maxLength={24} pattern="[A-Za-z0-9_]{3,24}"
              autoComplete="nickname" value={nickname} disabled={profileLocked || saving} onChange={event => setNickname(event.target.value)} aria-describedby="nickname-help" />
          </label>
          <label className="grid gap-1 text-sm">Уровень английского
            <select aria-label="Уровень английского" className="min-h-11 rounded-md border border-stone-300 bg-white px-3" value={level} disabled={profileLocked || saving} onChange={event => setLevel(event.target.value as EnglishLevel)}>
              {englishLevels.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <button className="secondary text-sm" type="submit" disabled={profileLocked || saving || data.loading}>{saving ? 'Сохраняем…' : 'Сохранить профиль'}</button>
        </div>
        <p id="nickname-help" className="text-xs text-stone-600">3–24 символа: латинские буквы, цифры и _. Email виден только вам.</p>
        {!complete && <p className="text-sm text-stone-700">Сохраните профиль, чтобы включить готовность и звонить партнёрам.</p>}
      </form>
      {data.enabled && <div className="space-y-3">
        <h2 className="font-medium">Готовы общаться</h2>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <label className="grid gap-1 text-sm">Поиск по никнейму
            <input type="search" className="min-h-11 min-w-0 rounded-md border border-stone-300 bg-white px-3" maxLength={24} value={query} onChange={event => setQuery(event.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">Уровень партнёра
            <select aria-label="Уровень партнёра" className="min-h-11 rounded-md border border-stone-300 bg-white px-3" value={filter} onChange={event => setFilter(event.target.value)}>
              <option value="">Все уровни</option>{englishLevels.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
        </div>
        {data.connected && data.state && data.state.partners.length === 0 && <p className="text-sm text-stone-600">Пока нет подходящих партнёров.</p>}
        <ul className="divide-y divide-stone-200">
          {data.state?.partners.map(partner => <li key={partner.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <p className="min-w-0 break-all text-sm"><span className="font-medium">{partner.nickname}</span> · {partner.englishLevel}</p>
            <div className="flex flex-wrap gap-2">
              <button className="primary text-sm" type="button" disabled={!data.state?.ready || !!call || busy || !data.connected} onClick={() => void client.call(partner.id)}>Позвонить</button>
              <button className="secondary text-sm" type="button" onClick={() => void client.block(partner.id, true)}>Заблокировать</button>
            </div>
          </li>)}
        </ul>
      </div>}
      {data.blocks.length > 0 && <div>
        <h2 className="font-medium">Заблокированные участники</h2>
        <ul className="mt-2 divide-y divide-stone-200">{data.blocks.map(partner => <li key={partner.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="break-all text-sm">{partner.nickname ?? 'Участник'}</span>
          <button className="secondary text-sm" type="button" onClick={() => void client.block(partner.id, false)}>Разблокировать</button>
        </li>)}</ul>
      </div>}
    </div>
  </section>
}
