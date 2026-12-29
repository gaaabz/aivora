# Cómo contribuir

Cualquiera puede abrir un issue, hacer un fork y proponer un cambio.

## Proponer un cambio

1. Si el cambio es grande, abre antes un issue para acordarlo.
2. Haz un fork y crea tu rama desde `dev`.
3. Instala y arranca el proyecto como explica el [`README.md`](README.md).
4. Ejecuta `pnpm lint` y `pnpm typecheck`.
5. Abre el PR hacia `dev`, no hacia `main`. Explica qué cambia y por qué.

No incluyas claves, datos de clientes ni rutas de tu equipo en el código, los mensajes ni las capturas.

Las contribuciones se aceptan con la misma licencia del proyecto, [MIT](LICENSE).

## Comprobaciones

Cada PR ejecuta el formato, los tipos y todas las pruebas en Linux y Windows. El resultado final es
**All checks**. Si tu PR viene de un fork, las comprobaciones empiezan cuando el mantenedor las autoriza.

Para ejecutar en Linux las pruebas que abren Electron hacen falta una pantalla y permiso para su aislamiento:

```sh
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
xvfb-run --auto-servernum pnpm test
```

El primer comando es para Ubuntu 24.04 y reduce una protección del sistema hasta que lo reinicies.

## Ramas y versiones

- `dev` recibe todos los cambios. Solo el mantenedor une los PRs.
- `main` solo recibe versiones, desde `dev`.

Para publicar una versión, el mantenedor une `dev` en `main` y publica en GitHub un release desde `main` con una
etiqueta nueva `vX.Y.Z`. `windows-installer.yml` construye el instalador, lo prueba en un Windows limpio y lo
adjunta a ese release. El mismo workflow se puede lanzar a mano para probar el instalador sin publicar nada: el
archivo queda 3 días en la ejecución.
