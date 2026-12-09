// The public pages (lobbies, a lobby, about, privacy): the header's theme button. The same choice as the app
// (localStorage desq-theme); the inline script in each page applies it before the first paint.
const btn = document.getElementById('theme-btn')
const label = () => btn?.setAttribute('aria-label', `Switch to the ${document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'} theme`)
label()
btn?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = next
  try {
    localStorage.setItem('desq-theme', next)
  } catch {}
  label()
})
