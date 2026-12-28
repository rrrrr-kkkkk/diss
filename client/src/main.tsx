import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Provider } from 'react-redux'
import { BrowserRouter } from 'react-router-dom'
import { store } from './app/store'
import { App } from './App'
import { asset } from './utils/assets'
import './styles/reference-tokens.css'
import './styles/global.scss'

const localTokens = import.meta.glob('./assets/tokens/tokens.css')
const favicon = asset('brand', 'favicon.svg')
if (favicon) {
  const link = document.createElement('link')
  link.rel = 'icon'
  link.href = favicon
  document.head.append(link)
}
async function start() {
  await localTokens['./assets/tokens/tokens.css']?.()
  createRoot(document.getElementById('root')!).render(
    <StrictMode><Provider store={store}><BrowserRouter><App /></BrowserRouter></Provider></StrictMode>,
  )
}
void start()
