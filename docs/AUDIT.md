# Auditoría de MinecraftVisor

Rama aislada: chatgpt/visor-audit. Base: a45926a7a5be1d2108170b2329b016d0f33159eb. No se modifica main.

## Hitos comprobados en CI
- [49225999206](https://github.com/Leonisaurov/MinecraftVisor/actions/runs/49225999206): línea base, Python, Node y Chromium WebGL2/SwiftShader.
- [49226952221](https://github.com/Leonisaurov/MinecraftVisor/actions/runs/49226952221): paletas vecinas, claves espaciales, margen de empaquetado, nenúfar y UV.
- [49227597575](https://github.com/Leonisaurov/MinecraftVisor/actions/runs/49227597575): conectividad por cara, origen flotante, grafo de columnas vacías.
- [49227927329](https://github.com/Leonisaurov/MinecraftVisor/actions/runs/49227927329): culling de frustum por sección y A/B en escena fija con 169 chunks.

| Escena | Quads antes | Quads después | Draw calls antes/después | Píxeles diferentes |
| --- | ---: | ---: | ---: | ---: |
| Aérea | 281284 | 113924 | 255/145 | 0/576000 |
| Suelo | 122768 | 66842 | 111/111 | 0/576000 |

No son benchmarks de GPU física. El tiempo CPU de envío aéreo aumentó de 0.4 a 0.65 ms (mediana de seis muestras), por lo que la reducción de quads no se debe extrapolar a FPS.

## Generador procedural
Compartir prefijos de hash, rejillas dispersas y paleta por histograma en vez de sort. 260 chunks comparados con la base: SHA-256 del JSON canónico concatenado cd7eca8cc00fa8eecd729173379379d94857733775bd0fb8b1fb4bc7e8b586d3. La prueba de referencia fija este resultado. A/B local de seis repeticiones alternadas de 49 chunks: mediana 0.798 s antes, 0.480 s después; los ensayos separados fueron ruidosos y no se garantiza esta mejora en todos los equipos. Se descartó paralelismo por hilos porque empeoró el rendimiento local.

## Validación y límites
Ejecutar python -m unittest discover -s tests -v y node tests/{camera,mesher,renderer,visibility}_check.mjs individualmente. CI produce capturas, métricas y ZIP de fuentes.

Pendientes: dependencia mcbe_edit (MinecraftBedrockEditor no accesible al momento de la auditoría), mundos reales de referencia, storages múltiples y agua, biomas 3D, iluminación, modelos/estados y entidades, resource packs, precisión de modelos fuera de margen, remallado entre workers, conectividad a través de chunks todavía desconocidos, LOD distante, streaming binario y mediciones en GPU física. El generador actual es aproximado: no es el generador oficial de Bedrock. No afirmar fidelidad del 100%.

## Capas de subchunk: soporte inicial
La API conserva todos los storages y mantiene los campos primarios compatibles. El cliente puede dibujar una capa secundaria que ocupa una celda de aire y el complemento de losas superior/inferior aisladas. Las otras superposiciones se cuentan y se notifican en HUD/API de diagnóstico. El test de Python usa datos sintéticos de un parser y el test Node ejecuta el mesher real; la CI incluye un fixture HTTP sintético, no una lectura LevelDB. Quedan geometría de líquidos por altura/corriente, culling exacto entre bloques sumergidos, todas las formas y la verificación con mundos originales.

## Streaming y reparación de bordes (siguiente etapa)
Identidad por petición, cancelación de fetch/espera obsoletos al salir del radio, descarte de mensajes tardíos, columnas vacías reconocidas y remallado diferido de vecinos ya emitidos, incluidas diagonales para AO. Se retienen datos de chunks activos en el worker. Regresiones Node de cancelación, reemplazo, espera y reparación; CI de teletransportes rápidos. El remallado sigue limitado a vecinos en el mismo worker: aún no hay intercambio de halos entre workers. No se declara mejora de FPS ni cobertura LevelDB.

## Transporte MCV1
El cliente pide /api/chunk?format=bin; el servidor mantiene JSON como formato predeterminado y el cliente admite ambos. MCV1 contiene metadatos JSON UTF-8 y palabras uint32 little-endian alineadas, sin Base64 por sección y con deduplicación exacta de palabras repetidas entre capas. Local: 49 chunks procedurales (semilla 123456789, coordenadas -3..3), JSON 628811 B frente a MCV1 498856 B; gzip nivel 1 96205 B frente a 69728 B. No implica una reducción igual de latencia ni tráfico para todos los mundos. El servidor aún genera las palabras como Base64 internamente; se conserva la compatibilidad con el lector existente. Tests de equivalencia Python/JS, HTTP, capas, coordenadas distantes y entradas truncadas.

## Halos entre workers
Los workers intercambian únicamente el perímetro horizontal de cada sección ocupada (60 columnas, 960 palabras uint16 por sección, más metadatos de paleta y offsets). Las ocho direcciones incluyen AO diagonal. El hilo principal reenvía los halos exclusivamente a los workers vecinos. Las llegadas tardías disparan el mismo remallado diferido; el caché de halos intenta retener los necesarios para meshes activos. Las columnas vacías se notifican sin palabras. Los tests comparan los accesos perimetrales con un volumen completo y simulan el traspaso de datos entre dos workers con paletas distintas. Se mide tráfico interno de palabras, no coste total de structured clone ni FPS.

## Líquidos: alturas y escaleras
El mesher conserva liquid_depth como parte de la identidad de la paleta. Niveles 0..7 se aproximan mediante (8-depth)/9 cuantizado a dieciseisavos; caída y agua procedural sin estado se conservan a altura completa. Cada esquina se promedia a partir de las cuatro celdas líquidas vecinas (incluidos halos); no es todavía la fórmula de render exacta de Bedrock. Referencia de semántica: https://minecraft.wiki/w/Water . Las escaleras rectas/interiores/exteriores e invertidas reciben geometría complementaria en cuartos, sin caras internas. Tests de alturas, continuidad y ocupación; fixture HTTP ampliado. Pendientes: sombreado/transparencia/UV de corrientes, interfaces con capas adyacentes, otras formas sumergidas y comparación contra Bedrock real.

## Agrupación del remallado
Ventana de silencio de 60 ms y límite de programación de lote de 180 ms, un remallado por tarea. Se agrupan llegadas antes de reconstruir, y una malla pendiente de subir a GPU se reemplaza por la versión más reciente. Métricas separadas de remallado generado, aplicado y uploads omitidos. La prueba sintética verifica que dos vecinos sucesivos quitan ambas caras interiores mediante una sola reparación central. El límite no garantiza latencia máxima total bajo carga, porque quedan tareas de mallado y transferencia.

## LOD experimental de semillas
Modo optativo (16/24/32 chunks), desactivado por defecto y no disponible en mundos guardados. Tiles de 64x64, cuadrícula de paso 4, alturas en esquinas compartidas obtenidas de la misma función de columnas del generador procedural y material central por celda. Los colores se derivan del atlas y tintes existentes. No se simulan árboles, cuevas, construcciones ni transparencia de agua a distancia. Frustum por tile, rangos por chunk que excluyen el radio cercano y cualquier columna ya cargada, buffers locales con origen flotante. Peticiones limitadas y cancelables, prioridad a terreno cercano, caché acotada por radio, liberación GPU al desactivar. El radio 12 cercano permite las 625 columnas solicitadas (antes cap 520). Quedan transiciones de costura, jerarquía multiescala, persistencia y LOD de mundos originales. CI comprueba activación, geometría cercana intacta y restitución pixel a pixel al desactivar. No se afirma equivalencia visual del LOD con geometría completa.

LOD v2: 4 vértices por celda y EBO uint16 compartido de 3072 B, reduciendo VBO por tile de 24576 a 16384 B (33.3%). Caché HTTP separada de hasta 512 tiles, no compite con respuestas MCV1. Tests de reutilización, límites y exclusión de geometría de detalle completo. Medición local inicial (e375102): seis tiles de 64x64, semilla 123456789, medianas de generación+serialización 133.0 ms MCV1 completo vs 6.45 ms LOD JSON, gzip por respuesta 22873 vs 267.5 bytes. Datos de superficie simplificada, no equivalencia de fidelidad. Se conserva la prueba de referencia de 260 chunks.

La primera CI LOD 49237127709 pasó las unitarias pero falló por timeout en carga de tiles. Se añade diagnóstico de errores, llamada fetch sin receiver incorrecto, dos lotes concurrentes de 8 tiles, respuesta HTTP batch validada (máx. 16), descarte de resultados obsoletos y cache HTTP. Se corrige IndexError del logger ante timeout de conexión. La CI exige todos los tiles solicitados y registra estado final aun si falla. No se atribuye éxito gráfico hasta confirmar el nuevo run.

LOD v4: vegetación distante derivada de las mismas decisiones de posición, especie y altura que el generador completo; la función de candidatos se comparte y el hash de los 260 chunks debe permanecer idéntico. Copas/troncos simplificados por cajas instanciadas de 20 B por instancia y una malla cubo compartida, con máscara de exclusión por chunk. No se reproducen hojas individuales, vegetación baja ni la generación oficial de Bedrock. Faldas verticales de 8 bloques en bordes contiguos al detalle completo: mitigan huecos verticales, no garantizan costuras idénticas. Coste por tile: 24 KiB VBO de superficie+faldas y 20 B por caja, EBO común 6 KiB. Pruebas de troncos reales del generador, máscaras, índices y captura A/B con/sin vegetación y faldas. CI anterior 49237966964: 285 tiles, 36 peticiones, 4.46 MiB de LOD sin vegetación/faldas, 0 diferencias al desactivar LOD. 

LOD v5: registro único de 24 bytes por árbol/cactus, frente a 60 bytes por árbol de tres cajas. Malla compartida reconstruye las tres piezas en shader; el tile usa solo una caja de copa cuando su chunk más cercano está a más de radio cercano + 8 chunks. Cactus mantiene tronco. Las métricas cuentan triángulos realmente enviados, incluso los descartados por máscara de shader; sin afirmación de FPS. Cambio de nivel discreto, aún sin transición progresiva. CI añade comparación A/B de árbol detallado vs adaptativo.

## Iluminación reconstruida experimental
Opción apagada por defecto. Reconstrucción de dos campos de 0..15 (cielo vertical y propagación por seis caras, bloques emisores con atenuación por distancia). Cubos opacos bloquean, agua y hojas atenúan el cielo, otras formas se aproximan como transparentes. Se utiliza un volumen de 18x384x18 con un halo de un bloque; no resuelve aún propagación completa a través de chunks (ni sky/block light guardados), ni formas de oclusión parciales, ni día/noche, ni luz de colores. Nether/End no reciben cielo. Se conserva el formato de vértices: la sombra de cara se modula por luz y el greedy incluye el nivel de luz en su clave, evitando fusionar caras con luz diferente; las formas no cúbicas usan el nivel de su celda. La opción recarga chunks, no altera el mundo, y desactivada mantiene el sombreado anterior. Tests de fuentes, atenuación, paredes, techo, dimensión, halo y malla real; fixture sintético de habitación cerrada en Chromium. No es certificación Bedrock.

## Flipbooks de texturas
Importador de tiras verticales PNG/TGA del pack local, resolución de atlas_tile mediante terrain_texture.json y variante explícita, secuencia frames, ticks_per_frame y blend_frames. Las entradas ambiguas/no disponibles se notifican, sin crear fotogramas ficticios. Manifest vacío por defecto: el atlas original no contiene tiras completas. Actualización WebGL2 de los rectángulos de tiles con padding y niveles mip 0/1/2; sin reconstruir mallas ni regenerar todo el mipmap. Reloj de 20 Hz, modo optativo y restauración de atlas estático al apagar. Se valida importación y animación en fixture sintético de dos colores, no la fidelidad de texturas vanilla faltantes. Referencia oficial: https://learn.microsoft.com/en-us/minecraft/creator/documents/createanimatedblocktexture .
