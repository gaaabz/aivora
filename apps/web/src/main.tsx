import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import { App } from "./App.tsx"
import { startRemote } from "./remote/start-remote"
import { startPreferences } from "./settings/preferences"
import "./styles.css"

document.documentElement.classList.add("dark")
startPreferences()

const container = document.getElementById("root")
if (container === null) throw new Error("#root is missing from index.html")

if (startRemote()) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
