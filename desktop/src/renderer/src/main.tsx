import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'
import { initApi } from './api'
import { Boot } from './Boot'
import { StoreProvider } from './store'
import { initTheme } from './theme'

initTheme()
createRoot(document.getElementById('root')!).render(
  <StrictMode><Boot init={initApi}><StoreProvider><App /></StoreProvider></Boot></StrictMode>
)
