# Asset Library 2

A local Windows desktop app for organising 3D assets. Import a model, inspect its dependencies, browse revisions and send a working copy to Blender. Asset Library keeps the imported files in a separate content-addressed store and verifies them on export.

![Asset Library displaying the Hart House card, an interactive model and the Archive action](docs/preview.png)

**Preview 4.3 candidate · Windows x64 · One sample**

[Application source and docs · MIT](LICENSE)  ·  [Hart House by Decco-ox · CC BY 4.0](ATTRIBUTION.md)  ·  [Third-party notices](src/Third%20party%20notices.txt)

## Try it

Use a short path on a local NTFS drive. Extract or clone the source into its own folder. Open PowerShell there. The build uses the Windows x64 .NET Framework compiler and Windows `tar.exe`. It reads two runtime archives from a local cache or downloads them when requested. Allow about 3 GB of free space for the packages, app and temporary files.

```powershell
.\Build.ps1 -Download
& "$env:LOCALAPPDATA\AssetLibrary2-HartHouse\Asset Library 2.exe"
```

The build checks both archives against [runtime-lock.json](runtime-lock.json) before extraction, compiles the launchers and creates a fresh local library. The app runs offline after building. No separate Node.js or Blender installation is needed to launch it. The build is unsigned. Review the source before running it.

For an offline build, put the two matching ZIP files listed in the lock file in a separate folder. Provide the absolute path to that folder and choose a new destination under an existing parent.

```powershell
.\Build.ps1 -Packages 'D:\RuntimeCache' -Destination 'D:\Apps\HartHouseDemo'
```

Existing destinations are refused. The cache and app stay outside the checkout. For a later build, choose another destination. Back up any work before changing libraries.

## Explore Hart House

1. Select **Hart House** under **All assets**. Use the preview controls to orbit the building, inspect its hierarchy or view its UV layout.
2. Open **History** to switch between the Blender scene and the FBX exchange version. The Blender scene is selected by default.
3. Choose **Open original** for a separate working copy, or **Export** to reconstruct the selected source package and generate a verification receipt.
4. Choose **Archive** to hide the asset with its history intact. Open **Archived** and choose **Restore** to bring it back.

| File | Role |
| --- | --- |
| [HartHouse.blend](samples/hart-house/HartHouse.blend) | Native scene with 193 objects, including 12 cameras and 10 lights |
| [HartHouse.fbx](samples/hart-house/HartHouse.fbx) | Second revision for interchange, with 171 mesh objects |
| [preview.glb](samples/hart-house/preview.glb) | Self-contained interactive preview with baked base-colour maps, shared by both revisions |
| [thumbnail.png](samples/hart-house/thumbnail.png) | Rendered image for the card |

The sample contains two versions of one asset. The Blender file browser history was cleared, the FBX source path was made relative and identifying PNG metadata was removed. The interactive GLB retains the original visible preview geometry, omits 66 render-hidden collision guides from the display, and now includes 28 baked UV base-colour maps derived from the original Blender materials. Optional JPEG metadata and comments have been stripped without re-encoding the pixels. The preview is still a representation: lighting, bump and arbitrary native shader effects may differ from Blender. Exports reproduce the files supplied here. FBX material mapping varies across applications, and the app keeps that compatibility warning visible. Use the Blender revision for the original scene structure and lighting.

See the [user guide](src/Guide.txt) for imports, recovery, backups, Blender and the optional Unreal Editor integration.

## Preview quality levels

Full is the default. In Studio choose **Build preview detail levels** on a static model with a verified self-contained GLB preview. The Hart House sample supports this operation; build its levels once to enable the four buttons. Basic and Standard are generated in the restricted Blender worker, checked for triangle count, file size, model bounds and glTF validity, and saved as display-only representations. Neither changes the source, Full preview, export, or thumbnail. A failed or non-beneficial reduction leaves the existing preview untouched. Animated, morphing, specialised, already-small or oversized models retain Full. Both input and output must pass the glTF validator; reductions have bounded model and decoded-texture budgets.

In the viewport choose Basic, Standard, Full or Auto. Auto is opt-in: it selects an already-built level from measured Full complexity (Basic at 250,000 triangles or 35 MiB, Standard at 100,000 triangles or 10 MiB; otherwise Full). The readout describes actual model triangles and loaded file size, not measured frame rate or VRAM. Switching retains the camera. Reduced models can omit fine architectural details and use smaller textures; inspect Full when examining individual features. Hart House has a reviewed specific roof simplification; other static meshes use component-level topology and bidirectional surface-error checks and retain Full when useful reduction cannot be established.
## Existing Hart House library

This candidate fixes a fresh sample. An existing catalogue retains its sealed preview member and does not update merely by installing the new code. After closing Asset Library and making a verified backup, the optional maintenance command can attach the reviewed display separately to a matching Hart House revision. It accepts only the exact previously released preview fingerprint and refuses a different custom display or wrong library identity. Test on a diagnostic copy first.

```powershell
node tools/refresh-hart-preview.cjs --apply 'D:\AssetLibraryTest\Library' '<expected-library-uuid>'
```

The display is not exported as the original. The native Blender and FBX bytes, revision seals, and older preview members remain intact. This tool is restricted to the matching Hart House preview; it is not an arbitrary material converter. The source UV colour raster and GLB embedding scripts are in tools; they require the original .blend and pre-update texture-free GLB from the preserved earlier release.

## Verify the release

Node.js 24.24.0 was used for these checks. No npm install is required. Run the snapshot check before making changes or generating local test data.

```powershell
node tools/verify-share.cjs
node tools/three-geometry-keys.cjs
node --test tests/core.test.cjs tests/sample.test.cjs tests/preview-scene.test.cjs tests/catalogue-layout.test.cjs
```

The first command compares files with [SHA256SUMS](SHA256SUMS) and rejects unexpected files, links or changed content. It checks consistency with this snapshot. Verify the archive against a trusted external checksum for provenance. The tests create disposable fixtures in `workbench` and the OS temporary directory.

## Keep local data private

This source tree includes no existing catalogue, backups, editor profiles, signing keys or Git history. Each build creates a new library identity. Keep working libraries and exports outside a repository. The included `.gitignore` allows only reviewed paths. It cannot prevent manual uploads or force-adding files.

For a first publication, use only this folder in a fresh, empty repository. After staging, run `node tools/verify-share.cjs --staged` to compare the exact Git index with the release files. Any difference needs review. This check does not inspect older commits, remote repositories or other folders.

## Licences and attribution

### Application

Copyright © 2026 Decco-ox. The [MIT License](LICENSE) covers Decco-ox’s own application source, build and test code, and written documentation. It excludes Hart House, its derivatives and third-party material. Keep the MIT copyright and permission notice with copies or substantial portions of the covered software.

### Hart House

**Hart House © 2026 Decco-ox** is available under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This covers the Blender and FBX files, the GLB preview, the rendered thumbnail, the Hart House artwork and Decco-ox’s rights in [the screenshot](docs/preview.png). The software and third-party elements visible in the screenshot retain their own terms.

Credit Decco-ox, include the licence link and indicate changes when sharing. The shared edition removes private file paths and render metadata. See [the credit line and file-by-file changes](ATTRIBUTION.md) and the [full CC BY 4.0 legal code](LICENSE-HART-HOUSE.txt).

### Third-party components

The original authors retain their rights. Their licences and notices apply to their contributions, including third-party excerpts embedded in other files.

- [Three.js and examples](src/three/LICENSE), including the modified module in `src/three/` and upstream excerpts in `tools/three-geometry-keys.cjs`
- [Lucide and Feather icon data](src/lucide-license.txt) in `src/icons.js`
- [Khronos glTF Validator](src/vendor/gltf-validator/LICENSE) and its [notices, including the Dart SDK](src/vendor/gltf-validator/NOTICES)
- [MikkTSpace](src/vendor/mikktspace/LICENSE), including its WebAssembly binary

The [component notices](src/Third%20party%20notices.txt) and [runtime list](runtime-lock.json) describe the separate Electron, Chromium and Blender distributions. Unreal Editor is optional. These runtimes and compiled launchers are outside this source archive.

The build creates a local app and leaves the root licence files in the source folder. When distributing a build or an exported sample, carry over the applicable notices, licence texts and credits. Check the terms for any runtimes you redistribute.

## Feedback

If you try Asset Library, I'd love to hear what worked, what didn't, and what would make it more useful in your own workflow. Please [share your feedback in GitHub Issues](https://github.com/Decco-ox/Asset-Library/issues/new). For bugs, include the app version, Windows version, asset format and steps to reproduce. Screenshots are welcome if they don't contain private assets, paths or personal information.
