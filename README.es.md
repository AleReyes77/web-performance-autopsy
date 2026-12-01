<p align="center"><img src="docs/assets/logo.svg" width="72" height="72" alt="Logotipo de Web Performance Autopsy"></p>

# Web Performance Autopsy

[![CI](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/ci.yml/badge.svg)](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/ci.yml)
[![CodeQL](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/codeql.yml/badge.svg)](https://github.com/AleReyes77/web-performance-autopsy/actions/workflows/codeql.yml)
[![Licencia: AGPL v3](https://img.shields.io/badge/licencia-AGPL--3.0--or--later-blue.svg)](LICENSE)
![Dependencias en ejecución](https://img.shields.io/badge/dependencias-0-6250d6)

🇬🇧 [Read in English](README.md)

**Descubre por qué una página web es lenta y explica la causa real, priorizada por evidencia.**

Muchas herramientas muestran que una web es lenta y entregan una lista de auditorías. Pero el desarrollador todavía
tiene que averiguar cuál de esos problemas hizo lenta *esta* carga, cuánto y por qué mecanismo. Web Performance
Autopsy combina la cascada de red, el análisis del bundle y la cobertura, la ejecución de JavaScript, el renderizado,
los saltos de diseño, el tamaño de las imágenes, los scripts de terceros, la latencia de las APIs y las Core Web
Vitals en **una explicación causal**:

```text
La página tarda 6,7 s en mostrar el contenido principal (LCP malo; objetivo ≤ 2,5 s).

En qué se va el tiempo — LCP 6,7 s
  ███·····················  Tiempo hasta el primer byte     698 ms  ← Servidor lento (470 ms)
  ██████████··············  Retraso en pedir el recurso     2,8 s   ← Imagen principal descubierta tarde (2,3 s)
                                                                    ← Respuesta lenta de API: GET /api/hero (519 ms)
  ███████████·············  Duración de la descarga         3,2 s   ← Imagen principal: 2,8 MB (2,9 s)
  █·······················  Retraso en pintar el elemento    39 ms

Cuello de botella probable
  Imagen principal: 2,8 MB  ·  ahorro estimado ~2,9 s de LCP  ·  confianza 80%

Cuellos de botella secundarios
  • Imagen principal descubierta tarde (2,8 s después del primer byte) — ~2,3 s LCP
  • Salto de diseño: imágenes o multimedia sin dimensiones (CLS +0,23)
  • Servidor lento: primer byte a los 698 ms — ~470 ms LCP, ~470 ms FCP

Investigación sugerida
  • Compara formatos de imagen: codifica AVIF y WebP junto al PNG actual con la misma calidad visual.
  • Prueba las dimensiones: aquí bastan unos 968px de ancho; sirve varios tamaños con srcset/sizes.
  • Evalúa la prioridad de carga: fetchpriority="high" y sin loading="lazy" en esta imagen.
  • Mide el impacto antes y después de los cambios con `perf-autopsy compare`.
```

**No es otro clon de PageSpeed**: es un motor que relaciona los problemas con sus consecuencias, prioriza los arreglos
por su impacto medido y después verifica sus propias predicciones con la siguiente medición.

## Cómo funciona

1. **Recolecta evidencia** con un Chrome o Edge real (sin interfaz, con red y CPU frenadas, por un *pipe* privado de
   DevTools) o importa un archivo **HAR** o un informe de **Lighthouse / PageSpeed Insights**.
2. **Divide cada métrica en fases**: LCP = primer byte → retraso en pedir el recurso → descarga → retraso en pintar;
   también FCP, TBT y CLS.
3. **21 analizadores** encuentran causas y estiman un **contrafactual** por cada fase que afectan ("sin esta causa,
   esta fase duraría X ms menos").
4. El **motor causal** evita contar dos veces el mismo tiempo dentro de cada fase, enlaza causas entre sí (API lenta →
   imagen descubierta tarde), las ordena e informa el tiempo que ninguna evidencia explica.
5. **`compare`** vuelve a medir después de un arreglo: veredictos frente al ruido entre corridas y ahorro previsto
   frente a ahorro medido. En la tienda demo el motor previó −6,2 s de LCP y se midieron −6,0 s.

Más detalles (en inglés): [modelo causal](docs/CAUSAL-MODEL.md) · [arquitectura](docs/ARCHITECTURE.md) ·
[formatos](docs/DATA-FORMAT.md) · Protección del proyecto (en español): [docs/legal/PROTECCION.es.md](docs/legal/PROTECCION.es.md)

## Inicio rápido

Requiere Node.js ≥ 22.18 y, para medir en vivo, Chrome, Edge, Chromium o Brave.

```bash
git clone https://github.com/AleReyes77/web-performance-autopsy.git
cd web-performance-autopsy
npm ci && npm run build

npm run demo:es           # explica la tienda demo lenta ya grabada (sin navegador)
npm run demo:compare      # antes/después de los arreglos, con verificación de la predicción
npm run demo:site         # levanta la tienda demo en http://127.0.0.1:4800/
node packages/cli/dist/main.js analyze http://127.0.0.1:4800/ --device desktop --lang es
```

## Uso

```bash
perf-autopsy analyze https://ejemplo.com --lang es                   # medición en vivo (móvil, Slow 4G, CPU 4×)
perf-autopsy analyze https://ejemplo.com --device desktop --runs 3 --save-snapshot antes.json
perf-autopsy analyze pagina.har                                       # DevTools → Network → Export HAR
perf-autopsy analyze lighthouse.json --lang es --out informe.html
perf-autopsy compare antes.json despues.json --lang es
perf-autopsy analyze https://ejemplo.com --budget lcp=2500,cls=0.1    # código 1 si se pasa del presupuesto (CI)
```

Formatos: `text` (con cascada en ASCII), `md`, `json` y `html` (un solo archivo, sin JavaScript).
`perf-autopsy --help --lang es` muestra todas las opciones.

## Seguridad

Las páginas analizadas son datos no confiables: los informes escapan todo y no contienen scripts (CSP estricta), la
salida de terminal se limpia de caracteres de control y el navegador corre con un perfil nuevo, el sandbox activado y
sin puerto de depuración. Ver [SECURITY.md](SECURITY.md).

## Licencia

Núcleo abierto bajo la [GNU AGPL v3 o posterior](LICENSE). Licencias comerciales y plugins premium:
[LICENSING.md](LICENSING.md). "Web Performance Autopsy" y su logotipo son marcas del autor y no están cubiertos por
la licencia del código ([TRADEMARKS.md](TRADEMARKS.md)). Las contribuciones requieren firmar el [CLA](CLA.md).

Copyright © 2026 Alejandro Reyes.
