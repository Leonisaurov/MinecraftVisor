#!/bin/sh
# Lanza el visor web de mundos Minecraft Bedrock.
#
#   ./run.sh --world /ruta/al/mundo      (carpeta o .mcworld)
#   ./run.sh --seed 123456789           (vista previa procedural)
#   ./run.sh                           (elige desde la página web)
#
# Opciones: --host 127.0.0.1 --port 8765
cd "$(dirname "$0")" || exit 1
exec python3 -m visor.server "$@"
