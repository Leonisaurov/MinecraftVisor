# MinecraftVisor

Visor web 3D para **mundos Minecraft Bedrock**: abre una carpeta de mundo (o un
`.mcworld`) y recorre el terreno real en el navegador, o escribe una **semilla**
para una vista previa procedural determinista.

- **Mundos reales**: lee LevelDB de Bedrock (subchunks v8/v9, paletas, NBT) con la
  librería del proyecto hermano `MinecraftBedrockEditor`. Solo lectura: nunca
  escribe sobre el mundo.
- **Render 3D**: WebGL2 propio (sin dependencias), con texturas oficiales del
  resource pack vanilla, culling de caras, oclusión ambiental, niebla, agua
  transparente y cielo degradado. Losas y escaleras se dibujan con su forma real.
- **Navegación**: WASD + ratón (pointer lock), Ctrl para correr, Espacio/Shift
  para subir/bajar, flechas para girar, R para volver al spawn, rueda para
  velocidad, sensibilidad e inversión del ratón ajustables, salto a
  coordenadas, selector de dimensión, control táctil en pantallas táctiles y
  captura de la vista en PNG.
- **Interfaz**: página de inicio para abrir mundo/semilla, explorador de
  carpetas del servidor, HUD con coordenadas/chunks/FPS y marcadores de
  entidades.
- **Optimizado para móvil**: vértices empaquetados en 12 bytes (frente a 36),
  un único EBO compartido con el patrón de quads (los índices no se envían ni se
  guardan por chunk), pool de workers de meshing por zonas 4×4 (conserva el
  culling entre vecinos), caché LRU de chunks decodificados, culling de caras y
  frustum por chunk con sus límites reales de altura, **culling de oclusión por
  BFS de secciones estilo Sodium** (solo se dibuja lo alcanzable a través de
  caras no opacas; cacheado hasta que cambia la sección de la cámara o los
  chunks), dibujo opaco de cerca a lejos (early-z), tope de chunks visibles,
  resolución dinámica según fps, mipmaps del atlas y buffers estáticos por chunk.

## Requisitos

- Python 3.10+ (probado con 3.14 en Termux).
- El repositorio hermano `../MinecraftBedrockEditor` con `mcbe_edit`, o bien
  `MCBE_EDIT_PATH` apuntando a él.
- `numpy` para el modo semilla (el resto funciona sin él).
- Un navegador con WebGL2 (Chromium/Firefox modernos).
- Opcional para reconstruir el atlas: ImageMagick y el resource pack vanilla.

## Uso

```sh
./run.sh --world /ruta/al/mundo        # carpeta de mundo o .mcworld
./run.sh --seed 123456789             # vista previa procedural
./run.sh                             # abre la página para elegir
```

Luego abre `http://127.0.0.1:8765/`.

También se puede lanzar sin interfaz gráfica en el dispositivo y abrir la URL
desde otro navegador de la red local:

```sh
./run.sh --world /ruta/al/mundo --host 0.0.0.0 --port 8765
```

## Semilla: vista previa, no paridad

El modo semilla **no** reproduce el generador interno de Minecraft (exigiría
paridad byte a byte con Bedrock, un proyecto aparte). Es una aproximación
determinista: la misma semilla produce siempre el mismo mundo, con océanos,
costas, biomas, cuevas, árboles y minerales. Para ver el mundo exacto abre su
carpeta o su `.mcworld`.

## API local

El servidor expone una API JSON simple (solo en `127.0.0.1` por defecto):

| Ruta | Descripción |
| --- | --- |
| `GET /api/status` | Mundo abierto, dimensiones, spawn, semilla |
| `GET /api/chunk?x=&z=&dim=` | Subchunks decodificados de un chunk |
| `GET /api/entities?dim=` | Entidades guardadas (actorprefix) |
| `GET /api/browse?path=` | Lista carpetas/mundos del servidor |
| `POST /api/open` | `{"world": "/ruta"}` o `{"seed": "123"}` |
| `POST /api/close` | Cierra el mundo actual |

## Estructura

```
visor/            servidor HTTP y fuentes de datos
  server.py       rutas, API y CLI
  world_source.py mundo Bedrock real (mcbe_edit)
  seed_source.py  generador procedural del modo semilla (numpy)
  noise.py        ruido determinista por semilla (escalar y vectorizado)
web/              cliente WebGL (sin dependencias)
  app.js          UI, controles y carga de chunks
  renderer.js     renderer WebGL2
  mesher.js       worker: descarga chunks, los decodifica y genera mallas
  textures.js     atlas oficial y clasificación de bloques
  assets/         atlas.png, block-tiles.json, blocks.json, terrain_texture.json
tools/
  build_atlas.py       reconstruye el atlas desde el resource pack vanilla
  build_block_tiles.py resuelve blocks.json → terrain_texture.json → atlas
tests/            pruebas y arneses de navegador
```

`block-tiles.json` es el único asset que carga el cliente: ya trae el tile de
cada cara de cada bloque resuelto contra el atlas oficial.

## Pruebas

Unittest (sin pytest):

```sh
python3 -m unittest discover -s tests -v
```

Arnés CDP sobre Chromium headless (UI/JS y capturas):

```sh
node tests/cdp_check.mjs --url http://127.0.0.1:8765/ --out /tmp/ui.png \
  --wait 5000 --eval "JSON.stringify(window.__visor.stats())"
```

Arnés Marionette sobre Firefox headless (render WebGL y capturas del canvas):

```sh
firefox --headless --profile /tmp/ff-profile --marionette &
python3 tests/marionette.py --url http://127.0.0.1:8765/ --wait 9 \
  --eval "JSON.stringify(window.__visor.stats())" \
  --eval2 '__visor.capture()' \
  --save-eval /tmp/vista.png
```

Nota de este dispositivo: el Chromium headless de Termux pierde el contexto
WebGL al dibujar (fallo del SwiftShader local), así que la verificación de
píxeles del render 3D se hace con Firefox; CDP se usa para la UI y el estado JS.
En un navegador con WebGL funcional no hay diferencia.

## Reconstruir el atlas

Con un resource pack vanilla descargado (por ejemplo de `Mojang/bedrock-samples`):

```sh
python3 tools/build_atlas.py \
  --textures /ruta/resource_pack/textures/blocks \
  --json-dir /ruta/resource_pack --out web/assets
python3 tools/build_block_tiles.py --assets web/assets
```

`build_atlas.py` recorre `textures/blocks` de forma recursiva, descarta los
mapas `_mers`, compone las capas overlay (lado del césped sobre tierra), deja un
margen de 2 px por tile (para mipmaps sin sangrado entre tiles) y guarda la
cobertura alfa y si cada textura es gris (tintable). `build_block_tiles.py`
resuelve después cada bloque usando `blocks.json` y `terrain_texture.json`.
