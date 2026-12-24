import { createRoot } from 'react-dom/client'
// Only the weights and script in use, bundled so the application works offline.
import '@fontsource/noto-naskh-arabic/arabic-600.css'
import '@fontsource/noto-sans-arabic/arabic-400.css'
import '@fontsource/noto-sans-arabic/arabic-500.css'
import '@fontsource/noto-sans-arabic/arabic-600.css'
import '@fontsource/noto-sans-arabic/arabic-700.css'
import '@fontsource-variable/source-sans-3'
import '@fontsource-variable/source-serif-4'
import './styles.css'
import App from './App'

createRoot(document.getElementById('root')!).render(<App />)
