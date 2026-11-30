type SpeechButtonProps = {
  label: string
  active: boolean
  disabled: boolean
  onClick: () => void
}

export function SpeechButton({ label, active, disabled, onClick }: SpeechButtonProps) {
  return (
    <button
      className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-stone-700 hover:bg-stone-100 disabled:cursor-default disabled:opacity-50 aria-pressed:bg-green-100 aria-pressed:text-green-800 aria-pressed:ring-1 aria-pressed:ring-green-700"
      type="button"
      lang="ru"
      aria-label={label}
      aria-pressed={active}
      title={active ? 'Остановить озвучивание' : label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
           stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 5 6 9H2v6h4l5 4V5ZM15.54 8.46a5 5 0 0 1 0 7.08m3.53-10.61a10 10 0 0 1 0 14.14" />
      </svg>
    </button>
  )
}
