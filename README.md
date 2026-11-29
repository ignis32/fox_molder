# Fox Molder

Casting mold generator that runs entirely in your browser. Open a closed STL, OBJ or 3MF model, pick a mold type, and download the parts as STL files, a 3MF project and a README with printing and casting notes. Nothing is uploaded anywhere.

**Use it online:** https://ignis32.github.io/fox_molder/

Interface languages: English, Russian, Serbian (Latin). See [Adding a language](#adding-a-language).

## Mold types

- **Two-part rigid mold.** Two halves split at the widest cross-section (or at a height you set), with three registration pins, a sealing lip, a pour funnel and air vents at the cavity's high points. The halves can be held by clamps, rubber bands (grooves are added) or M4 bolts:
  - in corner lugs (at the print bed, at the parting plane with a 45° gusset, or full height), or
  - inside widened walls ("box").

  Nut and screw-head sides, bolt offset, plastic around the nut, lug height and corner/edge rounding are adjustable. The tool checks each half for undercuts and warns if the casting could get stuck.
- **Silicone mold box.** A base with the model on it plus separate walls (rectangular, round, or following the outline). Shows the silicone volume and weight to mix.
- **Tray.** Up to 6×6 cells for ice, chocolate, soap or candles, with an undercut check.

Every result shows the mold size, the plastic volume, the casting volume and printing notes.

**Broken models.** If a model is not watertight, the tool says what is wrong (open and non-manifold edges) and offers an automatic repair: first it welds vertices, fixes flipped faces and fills holes, keeping all detail; if that is not enough, it rebuilds the shape from its volume (voxel ray-parity with a 3-axis vote, then manifold's level set), which smooths details finer than about 0.3 mm. The repaired model can be downloaded as STL.

## Run locally

Requires Node.js 18+.

```bash
npm install
npm run dev      # http://127.0.0.1:5173
npm test         # locale checks + geometry engine tests
npm run build    # static site in dist/
```

The `dist/` folder is a static site: serve it with any web server (nginx, `npx vite preview`, …). The server must send `.wasm` files as `application/wasm`.

## How it works

- [three.js](https://threejs.org/) loads the models and renders the preview.
- [manifold-3d](https://github.com/elalish/manifold) (WebAssembly) does the solid booleans, in a Web Worker so the page stays responsive.
- [JSZip](https://stuk.github.io/jszip/) packs the ZIP and the 3MF.

| File | Role |
|---|---|
| `src/mold.js` | Geometry engine: all mold types. Pure JS, also runs in Node (see `test/`). |
| `src/worker.js` | Web Worker that hosts the engine. |
| `src/main.js` | UI and the load → prepare → build pipeline. |
| `src/viewer.js` | three.js preview. |
| `src/export.js` | STL, 3MF, README and ZIP output. |
| `src/repair.js` | Automatic repair of non-watertight meshes. |
| `src/i18n.js`, `src/locales/` | Translations. |

## Adding a language

1. Copy `src/locales/en.json` to `src/locales/<code>.json`, where `<code>` is a language code such as `de`, `pt-BR` or `sr-Cyrl`.
2. Set `"_meta": { "name": "…" }` to the language's own name and translate the values. Keep the `{placeholders}` as they are.
3. Run `npm test`. It fails if a key is missing or a placeholder differs from English.

The new language appears in the switcher automatically. The page starts in the browser's language when it is available, otherwise in English, and remembers the user's choice.

## License

[MIT](LICENSE). Dependencies: three.js (MIT), manifold-3d (Apache-2.0), JSZip (MIT or GPLv3, used under MIT).
