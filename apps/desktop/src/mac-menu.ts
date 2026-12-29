import type { MenuItemConstructorOptions } from "electron"
import { APP_NAME } from "./installed-app.ts"

const LINE: MenuItemConstructorOptions = { type: "separator" }

export function macMenu(): MenuItemConstructorOptions[] {
  return [
    {
      label: APP_NAME,
      submenu: [
        { role: "about", label: `Acerca de ${APP_NAME}` },
        LINE,
        { role: "services", label: "Servicios" },
        LINE,
        { role: "hide", label: `Ocultar ${APP_NAME}` },
        { role: "hideOthers", label: "Ocultar otros" },
        { role: "unhide", label: "Mostrar todo" },
        LINE,
        { role: "quit", label: `Salir de ${APP_NAME}` },
      ],
    },
    {
      label: "Edición",
      submenu: [
        { role: "undo", label: "Deshacer" },
        { role: "redo", label: "Rehacer" },
        LINE,
        { role: "cut", label: "Cortar" },
        { role: "copy", label: "Copiar" },
        { role: "paste", label: "Pegar" },
        { role: "pasteAndMatchStyle", label: "Pegar sin formato" },
        { role: "delete", label: "Eliminar" },
        { role: "selectAll", label: "Seleccionar todo" },
      ],
    },
    {
      label: "Visualización",
      submenu: [
        { role: "resetZoom", label: "Tamaño real" },
        { role: "zoomIn", label: "Ampliar" },
        { role: "zoomOut", label: "Reducir" },
        LINE,
        { role: "togglefullscreen", label: "Pantalla completa" },
      ],
    },
    {
      role: "windowMenu",
      label: "Ventana",
      submenu: [
        { role: "minimize", label: "Minimizar" },
        { role: "zoom", label: "Zoom" },
        { role: "close", label: "Cerrar ventana" },
        LINE,
        { role: "front", label: "Traer todo al frente" },
      ],
    },
  ]
}
