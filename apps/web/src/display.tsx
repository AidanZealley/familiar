import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { Display } from './components/display'
import { queryClient } from './lib/familiar'

// A screen's own page, always dark, without the app's router, chat or
// settings, as an Echo Show has little memory.
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Display />
    </QueryClientProvider>
  </StrictMode>,
)
