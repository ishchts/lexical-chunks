import { useCallback, useEffect, useState } from 'react'

type SpeechRate = 0.75 | 1
const language = 'en-US'

export function createSpeechPlayer(
  synthesis: Pick<SpeechSynthesis, 'cancel' | 'getVoices' | 'speak'>,
  createUtterance: (text: string) => SpeechSynthesisUtterance,
) {
  let current: SpeechSynthesisUtterance | null = null

  function stop() {
    if (!current) return
    current = null
    synthesis.cancel()
  }

  return {
    stop,
    loadVoices: () => synthesis.getVoices(),
    play(text: string, rate: SpeechRate, onFinish: (failed: boolean) => void) {
      stop()
      const utterance = createUtterance(text)
      utterance.lang = language
      utterance.rate = rate
      const voices = synthesis.getVoices().filter((voice) => voice.lang.toLowerCase() === 'en-us')
      const voice = voices.find((voice) => voice.localService) ?? voices[0]
      if (voice) utterance.voice = voice

      function finish(failed: boolean) {
        if (current !== utterance) return
        current = null
        onFinish(failed)
      }

      utterance.onend = () => finish(false)
      utterance.onerror = () => finish(true)
      current = utterance
      try {
        synthesis.speak(utterance)
      } catch {
        finish(true)
      }
    },
  }
}

function browserPlayer() {
  if (typeof window === 'undefined' || !window.speechSynthesis
      || typeof window.SpeechSynthesisUtterance !== 'function') return null
  return createSpeechPlayer(window.speechSynthesis, (text) => new window.SpeechSynthesisUtterance(text))
}

export function useSpeechSynthesis() {
  const [player] = useState(browserPlayer)
  const [rate, setRate] = useState<SpeechRate>(1)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!player) return
    player.loadVoices()
    return player.stop
  }, [player])

  const stop = useCallback(() => {
    player?.stop()
    setActiveId(null)
    setFailed(false)
  }, [player])

  function speak(id: string, text: string) {
    if (!player) return
    if (activeId === id) {
      stop()
      return
    }
    setActiveId(id)
    setFailed(false)
    player.play(text, rate, (failed) => {
      setActiveId(null)
      setFailed(failed)
    })
  }

  return { supported: player !== null, activeId, rate, setRate, speak, stop, failed }
}
