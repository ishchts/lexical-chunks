import { describe, expect, it, vi } from 'vitest'
import { createSpeechPlayer } from '../src/web/use-speech-synthesis.js'

type Utterance = {
  text: string
  lang?: string
  rate?: number
  voice?: SpeechSynthesisVoice
  onend?: () => void
  onerror?: () => void
}

function setup(voices: SpeechSynthesisVoice[] = []) {
  const synth = {
    getVoices: vi.fn(() => voices),
    speak: vi.fn(),
    cancel: vi.fn(),
  }
  const utterances: Utterance[] = []
  const player = createSpeechPlayer(synth, (text) => {
    const utterance: Utterance = { text }
    utterances.push(utterance)
    return utterance as unknown as SpeechSynthesisUtterance
  })
  return { player, synth, utterances }
}

function voice(lang: string, localService: boolean): SpeechSynthesisVoice {
  return { lang, localService, default: false, name: lang, voiceURI: lang }
}

describe('speech playback', () => {
  it('prefers a local American voice and honors the selected speed', () => {
    const american = voice('en-US', true)
    const { player, synth, utterances } = setup([voice('en-GB', true), voice('en-US', false), american])

    player.play('Keep this in mind.', 0.75, vi.fn())

    expect(synth.speak).toHaveBeenCalledWith(utterances[0])
    expect(utterances[0]).toMatchObject({
      text: 'Keep this in mind.', lang: 'en-US', rate: 0.75, voice: american,
    })
  })

  it('requests en-US and normal speed even before voices are available', () => {
    const { player, utterances } = setup()

    player.play('Keep this in mind.', 1, vi.fn())

    expect(utterances[0]).toMatchObject({ lang: 'en-US', rate: 1 })
    expect(utterances[0].voice).toBeUndefined()
  })

  it('cancels the previous utterance without letting its events clear the new one', () => {
    const { player, synth, utterances } = setup()
    const firstFinished = vi.fn()
    const secondFinished = vi.fn()
    player.play('First', 1, firstFinished)
    player.play('Second', 0.75, secondFinished)

    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(synth.cancel.mock.invocationCallOrder[0]).toBeLessThan(synth.speak.mock.invocationCallOrder[1])
    utterances[0].onerror?.()
    expect(firstFinished).not.toHaveBeenCalled()
    expect(secondFinished).not.toHaveBeenCalled()

    utterances[1].onend?.()
    expect(secondFinished).toHaveBeenCalledWith(false)
  })

  it('ignores late events after stopping and reports errors from current playback', () => {
    const { player, synth, utterances } = setup()
    const stopped = vi.fn()
    player.play('Previous card', 1, stopped)
    player.stop()
    utterances[0].onend?.()
    expect(synth.cancel).toHaveBeenCalledTimes(1)
    expect(stopped).not.toHaveBeenCalled()

    const failed = vi.fn()
    player.play('Current card', 1, failed)
    utterances[1].onerror?.()
    expect(failed).toHaveBeenCalledWith(true)
  })
})
