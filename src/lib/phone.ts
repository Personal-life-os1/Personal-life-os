import { useSyncExternalStore } from 'react'

/** The phone layout follows the width of the window, so a narrow window on a computer gets it too. */
const query = () => matchMedia('(max-width: 639px)')
export const usePhone = () => useSyncExternalStore((f) => { const narrow = query(); narrow.addEventListener('change', f); return () => narrow.removeEventListener('change', f) }, () => query().matches)
/** Running as an application on an iPhone or iPad, where files and updates work differently. */
export const isIos = () => '__TAURI_INTERNALS__' in window && navigator.maxTouchPoints > 1 && /iPhone|iPad|Macintosh/.test(navigator.userAgent)
export const isMac = () => '__TAURI_INTERNALS__' in window && navigator.maxTouchPoints <= 1 && navigator.userAgent.includes('Macintosh')

/** Keeps dialogs above the on-screen keyboard. */
export function followKeyboard() {
  const v = window.visualViewport
  if (!v) return
  const f = () => {
    const kb = Math.max(0, innerHeight - v.height - v.offsetTop)
    document.documentElement.style.setProperty('--kb', `${kb}px`)
    document.documentElement.style.setProperty('--vvh', `${v.height}px`)
    document.documentElement.toggleAttribute('data-kb', kb > 120)
  }
  v.addEventListener('resize', f)
  v.addEventListener('scroll', f)
  f()
}
