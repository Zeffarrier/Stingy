# stingy

[English](README.en.md)

stingy es un plugin para Claude Code: un mapa de texto «funcionalidad → archivos» que Claude recibe al empezar, para que busque menos. En proyectos privados pequeños ahorró alrededor de un 10-19 % del coste al editar.

Los mensajes del plugin y el comando están en inglés.

## Instalación

Requisitos: Node 24 y git.

Dentro de Claude Code:

```
/plugin marketplace add Zeffarrier/stingy
/plugin install stingy@stingy
```

Después, en tu proyecto, ejecuta `/stingy:map`. Claude crea el archivo `STINGY.md` en la raíz. Revísalo y confírmalo en git.

Para probarlo desde una copia local:

```sh
claude --plugin-dir <ruta a la carpeta del plugin>
```

## Qué hace en cada momento

Sin `STINGY.md` no hace nada.

- **Al empezar la sesión** (también tras `/clear` o compactar) entrega el mapa a Claude, sin la línea `ignore`, y le pide que no edite `STINGY.md` salvo que el plugin se lo pida.
- **Al empezar la sesión, al enviar un prompt y al terminar cada respuesta** actualiza `STINGY.md` en silencio:
  - Corrige las rutas de los archivos renombrados.
  - Asigna cada archivo nuevo a la línea con la que está relacionado: un archivo del mapa lo menciona por su nombre, o él menciona a uno del mapa. Con empate o sin relación no lo asigna.
- **Al enviar un prompt**, si quedan rutas que ya no existen o archivos nuevos sin asignar, se lo dice a Claude para que lo arregle junto con sus ediciones.

Nunca bloquea ni abre turnos aparte.

## Formato de STINGY.md

```markdown
# Where everything is

Starting point; if it is not enough, search the rest.

- **login**: src/login.js, src/session.js
- **cart**: src/cart/, src/prices.js
- **shared**: src/db.js
- **ignore**: docs/
```

Cada línea es `- **nombre**: ruta, ruta`, con rutas relativas a la raíz. Una ruta terminada en `/` cubre toda la carpeta. `ignore` usa el mismo formato: solo sirve para que el plugin no avise de archivos nuevos en esas rutas, no se entrega a Claude y no significa que no haya que leerlas ni actualizarlas.

## Resultados

Cómo se midió:

- Sesiones automáticas con Sonnet 5.6 sobre copias de los proyectos, sin otros plugins (salvo en la prueba con ponytail).
- El coste es el que calcula Claude Code a precio de API.
- Dos proyectos privados, de 80 y 56 archivos de código (Python/TypeScript y Python/Kotlin/Rust). La prueba de VS Code es aparte.
- El mapa de uno de los dos proyectos se escribió a mano; el del otro lo generó `/stingy:map`.
- El margen es el intervalo del 95 % calculado por remuestreo.
- Se midió con los textos del plugin en español, antes de traducirlos al inglés; la lógica es la misma. Las tareas y casi todas las preguntas también estaban en español.
- Todas las sesiones de edición contadas pasaron las pruebas ocultas y las existentes.

Coste frente a no usar ningún plugin (negativo es más barato):

| Prueba | Coste | Margen (95 %) | Tokens |
|---|---|---|---|
| Editar, v0.1 (48 sesiones) | −10,5 % | de −16 a −5 | −17,2 % |
| Editar, versión actual, ronda A (8 tareas) | −14 % | de −25 a −2 | −12 % |
| Editar, versión actual, ronda B (8 tareas) | −19 % | de −29 a −7 | −16 % |
| Preguntas de arquitectura (8 preguntas) | −11 % | de −22 a −1 | −32 % |
| VS Code, 21.768 archivos (6 preguntas) | +2 % | de −14 a +22 | 0 % |

En VS Code el modelo ya conocía el código, así que un mapa no podía aportar mucho.

Tómalo como una orientación, no como una garantía:

- Casi todo se midió con una sola repetición por tarea, un solo modelo y proyectos pequeños.
- Un proyecto grande que el modelo no conozca está sin probar.

Los datos en bruto no se publican porque contienen código privado.

## Uso junto a ponytail

ponytail también entrega un mapa. Los dos juntos costaron un 12 % más que stingy solo (de +2 a +24, 32 sesiones).

Con `PONYTAIL_MAP_CHARS=1` costaron lo mismo (0 %, de −8 a +11). Ese ajuste quita el mapa de ponytail y conserva sus normas. En las pruebas se definió como variable de entorno.

## Límites

- No comprueba que la asignación sea correcta, solo que las rutas existan y los archivos nuevos estén asignados. Revisa los cambios de `STINGY.md`.
- La asignación va por nombres mencionados en el código: un nombre común como `user` puede acabar en la línea equivocada.
- Un archivo que quites a mano de una línea vuelve a añadirse mientras cuente como nuevo, salvo que esté en `ignore`.
- "Nuevo" significa agregado desde el último commit que tocó `STINGY.md`, incluidos los archivos sin seguimiento que git no ignora.
- Con más de 100 archivos nuevos a la vez no asigna ninguno.
- Los renombrados se detectan por similitud (`git diff -M`): con muchos cambios en el contenido se ven como ruta rota más archivo nuevo. Tampoco se corrigen las carpetas, ni un archivo renombrado dos veces sin confirmar el mapa entre medias, ni rutas nuevas con comas o backticks.
- Sin git, o en un repo sin commits, solo se detectan las rutas que ya no existen.
- Las rutas no pueden contener comas. No se admiten comodines.
- En un proyecto enorme el mapa solo señala carpetas.
- Claude puede dejar sin actualizar documentación relacionada. En las pruebas de la v0.1 la actualizó en 5 de 6 sesiones con stingy y en 6 de 6 sin él. En rondas posteriores también faltó alguna vez sin ningún plugin.

## Privacidad

- El plugin no usa la red. Solo lee archivos del proyecto y ejecuta git en local (en un clon parcial, git podría descargar objetos).
- Lo único que guarda son sus cambios en `STINGY.md`. Para detectar cambios copia el índice de git a una carpeta temporal y la borra al terminar; tu índice no se modifica; si el proceso se interrumpe, esa copia puede quedar en la carpeta temporal del sistema.
- Lee archivos del mapa y archivos nuevos para buscar menciones. No envía su contenido a ninguna parte.
- El mapa, y las rutas de los avisos, entran en el contexto de Claude.

## Pruebas

```sh
node --test test/*.test.mjs
```

## Licencia

[MIT](LICENSE).
