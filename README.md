# MinecraftVisor

Visor web 3D para **mundos Minecraft Bedrock**: abre una carpeta de mundo (o un
`.mcworld`) y recorre el terreno real en el navegador, o escribe una **semilla**
para una vista previa procedural determinista.

- **Mundos reales**: lee LevelDB de Bedrock (subchunks v8/v9, paletas, NBT) con la
  librería del proyecto hermano `MinecraftBedrockEditor`. Solo lectura: nunca
  escribe sobre el mundo.
- **Render 3D**: WebGL2 propio (sin dependencias), con texturas oficiales del
  resource pack vanilla, culling de caras, oclusión ambiental, niebla, agua
  transparente visible desde ambos lados, cielo degradado con sol y halo, y
  filtrado trilineal + anisotrópico del atlas en GPU real (en rasterizadores
  software se mantiene el filtrado barato). Losas, escaleras, puertas,
  trampillas, vallas, muros, paneles, antorchas, escaleras de mano, capas de
  nieve, alfombras y otras piezas se dibujan con su forma real (cajas parciales
  con UV recortado, no cubos con la textura estirada), usando las cajas exactas
  que publica el propio juego cuando están disponibles (muros, yunque, campana,
  compostera, muela, pastel, portal del End…) y modelos por estado para cable de
  redstone con conexiones, repetidores/comparadores, cofres, cajas de shulker,
  marcos, portales, carteles colgantes y contenedores.
- **Navegación**: WASD + ratón (pointer lock con movimiento crudo
  `unadjustedMovement` cuando el navegador lo admite y fallback si no; clic
  captura el ratón y Escape lo libera), Shift (o Ctrl) para correr, Z para
  zoom, Espacio/E subir, Q bajar, flechas para girar, R para volver al
  spawn, F niebla, H ocultar HUD, rueda para velocidad y Ctrl+rueda para
  distancia, sensibilidad e inversión del ratón ajustables, salto a coordenadas,
  selector de dimensión, control táctil en pantallas táctiles y captura de la
  vista en PNG. Velocidad normal 2 bloques/s y 6 con Shift (×3 configurable);
  la rotación usa solo desplazamiento relativo del ratón: 0.002 rad/px con
  sensibilidad 1, sin aceleración artificial. El ratón se lee con
  `pointerrawupdate` cuando existe, se
  acumula y aplica una vez por frame, y filtra los saltos que llegan cuando el
  cursor oculto choca con los bordes o esquinas de la ventana (por evento y por
  frame); tiene puntería fina con Alt o botón derecho y atajos `[` / `]` para la
  sensibilidad; la sensibilidad se compensa con el FOV del zoom; el movimiento
  del teclado se integra con dt (independiente de los fps); los ajustes se
  guardan en `localStorage`. Arrastrar para mirar ya no dispara la captura del
  ratón al soltar, y el arrastre se corta solo si se suelta el botón fuera de la
  ventana.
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
  resolución dinámica según fps reales (con prueba de mejora: si bajar la
  resolución no sube los fps, se revierte y no se insiste), mipmaps del atlas y
  buffers estáticos por chunk. Cuando la cámara y los chunks no cambian no se
  repinta nada: el último frame se reutiliza (ahorra GPU y batería en pausas).
- **Optimizaciones de fluidez**:
  - Subida de mallas a la GPU **presupuestada por frame** (~15 % del tiempo de
    frame, entre 2 y 8 ms): las ráfagas del worker ya no bloquean el frame.
  - **Pase opaco sin `discard`** y pase de recorte aparte (hojas, cristal,
    plantas): el `discard` desactivaba el early-z de todo el terreno en GPU
    móvil. Ambos comparten VAO: los quads de recorte van al final del buffer.
  - Mesher **2.3× más rápido** (tablas precalculadas por cara, AO y UV
    empaquetados sin ramas, vecinos resueltos una vez por chunk, decodificación
    de subchunks con tablas) y con **buffers reutilizados entre chunks** (menos
    basura del recolector).
  - **Espera corta a los vecinos del mismo worker** antes de mallar (con ack y
    timeout): evita caras de borde duplicadas que nunca se volvían a cullar
    (~25 % menos vértices en la medición A/B).
  - BFS de oclusión **limitado a 180 ms** durante el streaming, espiral de
    carga precalculada y tope de chunks coherente con lo que se dibuja; al
    volar se desaloja lo más lejano en vez de dejar de pedir lo cercano.
  - **Greedy meshing con repetición de textura**: las caras coplanares iguales
    (tile, tinte y AO) se fusionan en un solo quad; la repetición viaja en bits
    libres del vértice y el shader hace `fract()` del UV. Validado celda a celda
    contra el mesher original (mismas caras, mismos tiles/tintes/AO): 3.4× menos
    vértices y 3.4× menos memoria de mallas en la escena de prueba.
  - **Dibujo por rachas de secciones visibles**: el BFS de oclusión ya no solo
    decide si se dibuja el chunk; dentro de cada malla se dibujan únicamente las
    secciones alcanzables (los quads están ordenados por sección), con un solo
    draw para las rachas contiguas y vuelta al chunk completo si hay demasiadas.
  - DPR limitado en pantallas táctiles, sin `backdrop-filter` en el HUD (se
    recomponía sobre el canvas cada frame) y overlay de entidades oculto cuando
    no hay nada que dibujar.
  - Servidor con **caché LRU de chunks serializados**, `HTTP/1.1` keep-alive,
    **gzip de estáticos y respuestas JSON**, y **ETag/304** para que el
    navegador revalide sin volver a bajar los archivos: revisitar una zona ya no
    relee LevelDB ni reparsea NBT, y la página carga menos datos.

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
  assets/         atlas.png, block-tiles.json, block-shapes.json,
                  block-geometry.json, blocks.json, terrain_texture.json
tools/
  build_atlas.py          reconstruye el atlas desde el resource pack vanilla
  build_block_tiles.py    resuelve blocks.json → terrain_texture.json → atlas
  extract_block_shapes.py extrae las cajas exactas de shapes.brarchive
  extract_block_geometry.py extrae las geometrías JSON de models/blocks.brarchive
tests/            pruebas y arneses de navegador
```

El cliente carga `block-tiles.json` (tile de cada cara de cada bloque contra el
atlas oficial), `block-shapes.json` (cajas AABB exactas de las formas de bloque
que publica el propio juego) y `block-geometry.json` (las pocas geometrías de
bloque que el juego publica como JSON: cruz, carámbano, cama de paja y setas de
estante).

## Pruebas

Unittest (sin pytest):

```sh
python3 -m unittest discover -s tests -v
```

Comprobación del renderer sin GPU (stub de WebGL2 en Node):

```sh
node tests/renderer_check.mjs
```

Comprobación del mesher sin navegador (chunk sintético con piezas de cada
familia no cúbica: losas, escaleras, puertas, flores y plantas dobles, vallas,
muros, paneles, antorchas, enredaderas, bambú, faroles, calderos, yunques,
fogatas, velas, estalagmitas… y culling por cobertura):

```sh
node tests/mesher_check.mjs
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

## Formas exactas de bloque

El APK instalado trae `shapes.brarchive` con las cajas AABB que usa el juego
(muros con todas sus conexiones, yunque, campana, compostera, muela, pastel,
portal del End…). Con root se puede extraer y convertir al JSON que consume el
visor:

```sh
DIR=/data/app/.../com.mojang.minecraftpe-.../
su -c "unzip -p ${DIR}split_install_pack.apk \
  assets/assets/behavior_packs/vanilla/__brarchive/shapes.brarchive" > shapes.brarchive
python3 tools/extract_block_shapes.py --shapes shapes.brarchive \
  --out web/assets/block-shapes.json
```

`extract_block_shapes.py` no copia assets del juego: solo vuelca el nombre de
cada forma y los seis números de cada caja. El visor las usa cuando existen y
cae a sus modelos procedurales para las formas que el archivo no cubre (puertas,
escaleras, paneles, antorchas…). Los modelos visuales completos de Bedrock no
están en el resource pack: viven en el binario del juego, por eso el resto se
aproxima por nombre y estados.

## Geometrías oficiales de bloque

El juego también trae unas pocas geometrías completas como JSON (huesos, cubos,
UV por cara) en `models/blocks.brarchive`. Se extraen igual:

```sh
su -c "unzip -p ${DIR}split_install_pack.apk \
  assets/assets/resource_packs/vanilla/__brarchive/models/blocks.brarchive" \
  > models_blocks.brarchive
python3 tools/extract_block_geometry.py --models models_blocks.brarchive \
  --out web/assets/block-geometry.json
```

El visor las renderiza con la familia `geo` del mesher (UV explícita por cara,
tamaños negativos para espejar y rotación alrededor del pivote).

### Texturas animadas (opcional)

El atlas incluido solo conserva los primeros fotogramas. Para importar flipbooks desde un resource pack que corresponda al atlas, instala Pillow y ejecuta:

```sh
python -m pip install pillow
python tools/build_animations.py --pack /ruta/resource_pack --atlas-map web/assets/atlas-map.json --out web/assets/atlas-animation.json
```

Activa «Texturas animadas» en los ajustes. El visor respeta el orden y duración de fotogramas, e interpola a 20 Hz cuando `blend_frames` está habilitado. No vuelve a mallar el terreno; actualiza solo los tiles y sus dos mipmaps. El importador informa de entradas sin imagen o sin correspondencia inequívoca en el atlas. No incluye los fotogramas vanilla que no estaban en el ZIP. Usa el pack del que se construyó el atlas; variantes complejas y animaciones de entidades no están cubiertas.

Referencia: [Microsoft Learn: Create an Animated Block Texture](https://learn.microsoft.com/en-us/minecraft/creator/documents/createanimatedblocktexture).

### Lector alternativo de mundos guardados

Si no está disponible MinecraftBedrockEditor, se puede usar el backend opcional Amulet-LevelDB con el decodificador NBT/subchunk propio. En Linux x86-64, la CI prueba Python 3.14 y `amulet-leveldb==1.1.1`:

```sh
python3.14 -m pip install numpy amulet-leveldb==1.1.1
MCVISOR_READER=amulet python3.14 -m visor.server --world /ruta/mundo.mcworld
```

El backend alternativo copia el directorio `db` a un temporal antes de abrirlo con la biblioteca nativa; requiere espacio adicional y que el juego/servidor haya cerrado el mundo para obtener una instantánea coherente. No abre el original para escritura. Subchunks persistentes v8/v9, múltiples capas, level.dat y actores NBT little-endian. Versiones anteriores y paletas runtime se reportan como no soportadas; no se declara compatibilidad total. El modo seed sigue sin requerir esta biblioteca. La CI usa [Parkour Sample World de Microsoft](https://github.com/microsoft/minecraft-samples/tree/5e04b6f719c316b0611f569af0cab7d6e9a2fb26/parkour_sample_world) como referencia externa, sin incorporar sus datos al repositorio.

### Tintes de biomas guardados (optativo)
Activa «Tintes de bioma guardado (pack)». La tabla inicial contiene los colores de agua de las definiciones legado 1.20 de Mojang y no pretende coincidir con todas las versiones. Para un pack propio:

```sh
python tools/build_biome_colors.py --pack /ruta/resource_pack --ids /ruta/biome_id_map.json --out web/assets/biome-colors.json
````
El mapa de IDs debe corresponder a la versión del mundo. Se importan colores RGB fijos de hierba/follaje y agua, incluyendo el agua del formato legado; las referencias color_map se notifican y no se resuelven por aproximación. El modo no cambia la semilla procedural ni los LOD. Reinicia/recarga el visor después de cambiar la tabla. Ver [documentación Client Biomes](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/clientbiomesreference/examples/clientbiomesoverview).

### Entidades tridimensionales (modelos opcionales)
Importa recursos del mismo pack con:

```sh
python -m pip install pillow
python tools/build_entity_models.py --pack /ruta/resource_pack --entity minecraft:chicken
```

Recarga el visor. La opción Entidades controla modelos 3D disponibles y marcadores 2D para los demás. Se admite la pose estática base de geometrías modernas por huesos/cubos, con textura default; no las animaciones, Molang, bebés, equipo ni todas las variantes. Los estados no compatibles permanecen como marcadores. El manifest inicial está vacío; los modelos y texturas se importan localmente, no se descargan automáticamente durante el uso.

Para packs con varias definiciones del mismo ID, utiliza `--client minecraft:chicken=entity/chicken.entity.json` y, si hay varias geometrías con el mismo identificador, `--geometry geometry.chicken.v1.12=models/entity/chicken.geo.json`. No se elige una versión arbitrariamente.

Para materiales de recorte de doble cara, indica huesos con `--two-sided 'minecraft:chicken=leg*'`. Se conserva el culling normal en el resto del modelo. La asignación de materiales mediante render controllers aún no es automática.

### Vista previa esquelética de entidades

El importador admite una animación de rotación explícita, por ejemplo `--animation 'minecraft:chicken=animations/chicken.animation.json#animation.chicken.move'`. La casilla «Vista previa de animación (no guardada)» reproduce la pose del clip a 20 pasos por unidad de reloj (1 unidad/segundo). Para clips ligados a distancia, esa unidad es una distancia virtual de demostración, no movimiento guardado. Desactivarla restaura exactamente la malla base. Subconjunto inicial: rotación constante, keyframes numéricos lineales y expresiones acotadas `math.cos(query.anim_time * n) * a` y `math.sin(...)` (grados), sin eval. No se ejecutan scripts, controladores, escalado, traslación, mezclas ni Molang general. Un clip no soportado conserva el modelo estático.

La vista previa también admite canales `position` y `scale`, escala uniforme numérica y keyframes lineales. No se interpretan escala negativa, expresiones de escala, `pre/post` ni splines. Ejemplo adicional: `--animation 'minecraft:bat=animations/bat.animation.json#animation.bat.flying' --two-sided 'minecraft:bat=*'` con geometría `geometry.bat_v2`. No se activa automáticamente el vuelo de una entidad guardada. La prueba de escala usa `animation.chicken.baby_transform` como transformación explícita, no como soporte de entidades bebé.

### Expresiones y capas de vista previa
Se admiten operadores aritméticos, comparaciones, booleanos, ternario, funciones matemáticas acotadas y las consultas `query.anim_time` y `query.key_frame_lerp_time`. Se interpretan `pre`/`post` lineales (incluidas expresiones); no scripts, variables arbitrarias, `this`, splines ni controladores. `--layer 'minecraft:chicken=animations/chicken.animation.json#animation.chicken.baby_transform@0.5'` añade una capa de demostración de peso fijo al clip principal. Cada capa usa el reloj virtual de preview; las rotaciones/traslaciones suman deltas y las escalas multiplican factores interpolados desde identidad. No reproduce automáticamente las mezclas del cliente original ni reconstruye estados guardados.

### Controladores de vista previa
El importador admite `--controller 'minecraft:bat=animation_controllers/bat.animation_controllers.json#controller.animation.bat.move' --controller-clips minecraft:bat=animations/bat.animation.json`. Se interpretan estados iniciales, listas de clips declarados y transiciones ordenadas condicionadas por el subconjunto Molang. En el visor, activa la vista previa y alterna «Preview: reposo del murciélago». La consulta is_resting es un control de demostración compartido; target_x/y_rotation se fijan en cero, no se deducen de la instantánea. Sin scripts de entrada/salida, transiciones con mezcla temporal, controladores anidados ni reloj de movimiento por actor. Al apagar la vista previa se reinicia el controlador y se restaura la pose estática.
