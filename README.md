# Aivora

Aivora es una aplicación de escritorio para Windows y macOS que ayuda a preparar el contenido de redes sociales de
varios clientes. Conversas con un agente de IA, Claude Code o Codex, y el agente trabaja con los datos de cada
cliente: su marca, sus piezas, sus tareas y su calendario.

Aivora no tiene cuentas ni servidor propio. Usa los programas oficiales de Claude Code y Codex con la sesión que
ya tienes en tu equipo.

## Qué hace hoy

- **Chat** con Claude Code o Codex, con las conversaciones separadas por cliente.
- **Contenido**: textos, imágenes y vídeos que revisas y apruebas, con su calendario.
- **Publicación** en Instagram y Facebook a través de Meta Business Suite, en un navegador dentro de la
  aplicación. Solo publica piezas aprobadas.
- **Tareas y rutinas** para organizar el trabajo y repetir encargos.

## Qué necesita

- Windows de 64 bits (x64), o macOS 12 o posterior, con Apple Silicon o Intel.
- Claude Code o Codex, con la sesión iniciada. Si no los tienes, puedes instalarlos desde
  **Ajustes › Proveedores**.
- Para crear imágenes: Codex con un plan de pago de ChatGPT.
- Para publicar: Claude Code.

En macOS todavía no funcionan los subtítulos ni el dictado. Las imágenes diseñadas y crear, convertir y editar vídeos
sí funcionan, desde macOS 13. Aivora indica en **Ajustes** qué puede instalar en tu equipo.

Las imágenes diseñadas, los vídeos, el dictado y la memoria usan programas adicionales. Aivora muestra qué va a
descargar y lo instala solo si lo aceptas.

Para los vídeos, Aivora descarga FFmpeg 9.1 (licencia GPLv3). En macOS lo compila
[Martin Riedl](https://ffmpeg.martin-riedl.de), con su [código fuente](https://git.martin-riedl.de/ffmpeg/build-script),
y en Windows, [Gyan Doshi](https://www.gyan.dev/ffmpeg/builds/).

## Instalación

### Windows

1. Descarga `Aivora-Setup-X.Y.Z-x64.exe` desde la
   [última versión publicada](https://github.com/gaaabz/aivora/releases/latest).
2. Ábrelo. El instalador no está firmado, así que Windows puede avisar de que el editor es desconocido: elige
   **Más información** y luego **Ejecutar de todas formas**.

Se instala solo para tu usuario y no pide permisos de administrador.

Aivora busca versiones nuevas al abrirse y cada hora. Cuando hay una, muestra un botón en el pie de la barra
lateral para descargarla, y no instala nada hasta que lo confirmas. También puedes buscarla en
**Ajustes › General**.

### macOS

1. Abre el menú Apple › **Acerca de esta Mac** y mira el chip. Desde la
   [última versión publicada](https://github.com/gaaabz/aivora/releases/latest), descarga
   `Aivora-X.Y.Z-mac-arm64.dmg` si es Apple (M1 o posterior), o `Aivora-X.Y.Z-mac-x64.dmg` si es Intel.
2. Abre el archivo y arrastra **Aivora** a la carpeta **Aplicaciones**.
3. Abre Aivora desde **Aplicaciones**. macOS la bloquea la primera vez: cierra el aviso sin mover la app a la
   papelera.
4. Ve a **Ajustes del Sistema › Privacidad y seguridad**, baja hasta el aviso sobre Aivora y pulsa **Abrir
   igualmente**. macOS te pide la contraseña de tu Mac.

**Aivora no tiene la firma de Apple, así que macOS no puede comprobar quién publicó la app.** Descárgala solo desde
la página de versiones de este repositorio. El permiso del paso 4 vale solo para Aivora: no hace falta desactivar
ninguna protección del sistema, y no lo hagas aunque te lo pidan.

Al cerrar la ventana, Aivora sigue abierta en el Dock. Para salir, usa **Aivora › Salir de Aivora** o Cmd+Q.

En macOS, Aivora avisa cuando hay una versión nueva y abre su página de descarga, pero no la instala. Para
actualizar, sal de Aivora y repite los pasos: al arrastrarla, elige **Reemplazar**. Tus datos se conservan. Después
de actualizar, macOS puede pedirte la contraseña para que Aivora use su clave del llavero, «Aivora Safe Storage»:
elige **Permitir siempre**.

## Desarrollo

Necesitas Node.js 22 o posterior y pnpm. Las comprobaciones automáticas usan Node.js 22 y pnpm 11.20.0.

```sh
pnpm install
pnpm dev
```

`pnpm dev` abre la aplicación y usa el puerto 5173. Para usar otro, define `AIVORA_DEV_PORT`.

| Comando          | Qué hace                                |
| ---------------- | --------------------------------------- |
| `pnpm lint`      | Revisa el formato y los errores comunes |
| `pnpm typecheck` | Revisa los tipos                        |
| `pnpm test`      | Ejecuta todas las pruebas               |

El código está en `apps/web` (interfaz), `apps/desktop` (ventana y navegador), `apps/backend` (agentes y datos) y
`packages/contracts` (tipos que comparten). Para proponer un cambio, lee [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Qué datos guarda y dónde

Aivora guarda sus datos en tu equipo, en `%APPDATA%\Aivora` en Windows y en
`~/Library/Application Support/Aivora` en macOS:

| Ruta                                   | Contenido                                                           |
| -------------------------------------- | ------------------------------------------------------------------- |
| `aivora.db`                            | Clientes, conversaciones, piezas, tareas, rutinas y publicaciones   |
| `media`, `brand`                       | Imágenes, vídeos y archivos de marca de cada cliente                |
| `vault.json`, `providers-secrets.json` | Claves, cifradas con la protección de Windows o el llavero de macOS |
| `Partitions`                           | Sesiones del navegador de la aplicación, separadas por cliente      |
| `memory`                               | Memoria de los agentes, si la instalas                              |
| `suites`                               | Programas adicionales que aceptaste instalar                        |

Lo que escribes en el chat y los archivos que el agente usa llegan a Anthropic o a OpenAI a través de Claude Code
o Codex, según el que elijas.

Al desinstalar Aivora, esa carpeta se conserva. Bórrala a mano si quieres eliminar los datos. Con `pnpm dev`, los
datos van a la carpeta `Electron`, al lado de la anterior, separados de los de la aplicación instalada.

## Avisos de terceros

Los avisos del código de terceros están en [`LICENSE-t3code.md`](LICENSE-t3code.md),
[`LICENSE-hyperframes.md`](LICENSE-hyperframes.md) y en el archivo `LICENSE` de cada carpeta de `third_party`.

## Licencia

Aivora se publica con la licencia MIT. El texto completo está en [`LICENSE`](LICENSE).
