import { useState, type FormEvent } from 'react'
import { readGuestProgress } from './guest-training.js'

export function AuthPage({ register }: { register: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [guestCount] = useState(() => readGuestProgress().length)
  const title = register ? 'Регистрация' : 'Вход'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/auth/${register ? 'register' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: String(fields.get('email')).trim(),
          password: fields.get('password'),
          ...(fields.has('transfer') ? { guestProgress: readGuestProgress() } : {}),
        }),
      })
      if (response.ok) {
        window.location.assign('/')
        return
      }
      if (response.status === 429) setError('Слишком много попыток. Попробуйте через минуту.')
      else if (response.status === 409) setError('Аккаунт с таким email уже есть. Войдите в него.')
      else if (response.status === 401) setError('Неверный email или пароль.')
      else if (response.status === 400) setError('Проверьте email и пароль.')
      else setError('Не удалось выполнить запрос. Попробуйте ещё раз.')
    } catch {
      setError('Не удалось подключиться. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mx-auto w-full max-w-md px-4 pt-10 pb-12 sm:px-8 sm:pt-20">
      <a href="/" className="mb-6 inline-block text-sm text-stone-700 underline">К тренировке</a>
      <section className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm sm:p-8">
        <h1 className="mb-5 text-3xl font-semibold tracking-tight">{title}</h1>
        <form className="space-y-4" onSubmit={event => void submit(event)}>
          <label className="block text-sm font-medium">
            Email
            <input className="auth-input" type="email" name="email" autoComplete="email"
                   maxLength={254} required />
          </label>
          <label className="block text-sm font-medium">
            Пароль
            <input className="auth-input" type="password" name="password"
                   autoComplete={register ? 'new-password' : 'current-password'}
                   minLength={register ? 15 : undefined} maxLength={128}
                   aria-describedby={register ? 'password-help' : undefined} required />
            {register && <span id="password-help" className="mt-1 block text-xs text-stone-600">От 15 символов</span>}
          </label>
          {register && guestCount > 0 && (
            <label className="flex items-start gap-2 text-sm text-stone-700">
              <input className="mt-1 accent-green-900" type="checkbox" name="transfer" />
              <span>Перенести гостевой прогресс в аккаунт ({guestCount})</span>
            </label>
          )}
          {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
          <button className="primary w-full" type="submit" disabled={busy}>
            {busy ? 'Подождите…' : register ? 'Создать аккаунт' : 'Войти'}
          </button>
        </form>
        <a className="mt-5 inline-block text-sm text-green-900 underline" href={register ? '/login' : '/register'}>
          {register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт'}
        </a>
      </section>
    </main>
  )
}
