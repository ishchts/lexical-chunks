import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app.js'
import { AuthPage } from './auth-page.js'
import './styles.css'

const path = window.location.pathname
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {path === '/login' || path === '/register' ? <AuthPage register={path === '/register'} /> : <App />}
  </StrictMode>,
)
